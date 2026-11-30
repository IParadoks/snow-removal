
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function response(body: unknown, status = 200) {
  return new Response(
    JSON.stringify(body),
    {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    }
  );
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return response({ error: "Method not allowed" }, 405);
  }

  try {
    // 1. Проверяем авторизацию
    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.replace(/^Bearer\s+/i, "");

    if (!jwt) {
      return response({ error: "Unauthorized" }, 401);
    }

    const url = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!url || !anonKey || !serviceKey) {
      console.error("Missing Supabase environment variables");
      return response({ error: "Server configuration error" }, 500);
    }

    const callerClient = createClient(url, anonKey, {
      global: {
        headers: { Authorization: `Bearer ${jwt}` },
      },
    });

    const {
      data: { user },
      error: userError,
    } = await callerClient.auth.getUser();

    if (userError || !user) {
      return response({ error: "Invalid session" }, 401);
    }

    // 2. Проверяем входные данные
    const body = await req.json();
    const { ticket_id, message_id } = body;

    if (!ticket_id || !message_id) {
      return response({ error: "Missing ticket_id or message_id" }, 400);
    }

    // 3. Подключаемся к базе
    const db = createClient(url, serviceKey);

    // 4. Получаем заявку
    const { data: ticket, error: ticketError } = await db
      .from("tickets")
      .select("id, client_id, service, address")
      .eq("id", ticket_id)
      .maybeSingle();

    if (ticketError || !ticket) {
  console.error("Ticket lookup failed:", ticketError);

  return response({
      error: "Ticket lookup failed",
      details: ticketError?.message,
      code: ticketError?.code,
      ticket_id: ticket_id
      }, 404);
    }

    // 5. Получаем сообщение
    const { data: message, error: msgError } = await db
      .from("messages")
      .select("id, ticket_id, sender_id, sender_role, text, message_type")
      .eq("id", message_id)
      .eq("ticket_id", ticket_id)
      .maybeSingle();

    if (msgError || !message) {
      return response({ error: "Message not found" }, 404);
    }

    // 6. Проверяем права отправителя
    if (message.sender_id !== user.id) {
      return response({ error: "Sender ID mismatch" }, 403);
    }

    let recipientRole: string;

    if (message.sender_role === "client") {
      // Клиент может отправлять уведомления только по своей заявке
      if (ticket.client_id !== user.id) {
        return response({ error: "Client does not own this ticket" }, 403);
      }

      recipientRole = "admin";

    } else if (
      message.sender_role === "admin" ||
      message.sender_role === "system"
    ) {
      // Проверяем права администратора
      const { data: profile, error: profileError } = await db
        .from("profiles")
        .select("is_admin")
        .eq("user_id", user.id)
        .maybeSingle();

      if (profileError || !profile?.is_admin) {
        return response({ error: "Admin access denied" }, 403);
      }

      recipientRole = "client";

    } else {
      return response({ error: "Unsupported sender role" }, 400);
    }

    // 7. Получаем подписки получателей
    let subscriptionsQuery = db
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth, user_id, role, ticket_id")
      .eq("role", recipientRole);

    if (recipientRole === "admin") {
      subscriptionsQuery = subscriptionsQuery.is("ticket_id", null);
    } else {
      subscriptionsQuery = subscriptionsQuery.eq("ticket_id", ticket_id);
    }

    const {
      data: subscriptions,
      error: subError,
    } = await subscriptionsQuery;

    if (subError) {
      console.error("Subscription query error:", subError);
      return response({ error: "Cannot load subscriptions" }, 500);
    }

    if (!subscriptions || subscriptions.length === 0) {
      return response({
        sent: 0,
        message: "No push subscriptions found",
      });
    }

    // 8. Настраиваем Web Push
    const publicKey = Deno.env.get("VAPID_PUBLIC_KEY");
    const privateKey = Deno.env.get("VAPID_PRIVATE_KEY");
    const subject = Deno.env.get("VAPID_SUBJECT");

    if (!publicKey || !privateKey || !subject) {
      console.error("Missing VAPID configuration");
      return response({ error: "VAPID configuration missing" }, 500);
    }

    webpush.setVapidDetails(subject, publicKey, privateKey);

    // 9. Формируем уведомление
    const preview =
      message.message_type === "image"
        ? "Отправлена фотография"
        : (message.text || "Новое сообщение")
            .replace(/\s+/g, " ")
            .slice(0, 130);

    const payload = JSON.stringify({
      title:
        recipientRole === "admin"
          ? "Новое сообщение от клиента"
          : "Ответ по вашей заявке",
      body: `${ticket.address ? ticket.address + " · " : ""}${preview}`,
      url:
        recipientRole === "admin"
          ? "admin.html"
          : `chat.html?ticket=${encodeURIComponent(ticket_id)}`,
      tag: `ticket-${ticket_id}`,
    });

    // 10. Отправляем уведомления
    const results = await Promise.all(
      subscriptions.map(async (sub) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.p256dh,
                auth: sub.auth,
              },
            },
            payload
          );

          return { success: true };

        } catch (error) {
          const pushError = error as {
            statusCode?: number;
            message?: string;
          };

          console.error(
            "Push delivery error:",
            pushError.statusCode,
            pushError.message
          );

          if (
            pushError.statusCode === 404 ||
            pushError.statusCode === 410
          ) {
            await db
              .from("push_subscriptions")
              .delete()
              .eq("id", sub.id);
          }

          return {
            success: false,
            error: pushError.message || "Push failed",
          };
        }
      })
    );

    const sent = results.filter((r) => r.success).length;
    const failed = results.length - sent;

    return response({
      sent,
      failed,
      total: subscriptions.length,
    });

  } catch (error) {
    console.error("send-chat-push error:", error);

    return response({
      error: "Internal server error",
    }, 500);
  }
});
