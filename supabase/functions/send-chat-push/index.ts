import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: corsHeaders });

  const authHeader = req.headers.get("Authorization") || "";
  const jwt = authHeader.replace(/^Bearer\s+/i, "");
  if (!jwt) return new Response("Unauthorized", { status: 401, headers: corsHeaders });

  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const callerClient = createClient(url, anonKey, { global: { headers: { Authorization: `Bearer ${jwt}` } } });
  const { data: { user }, error: userError } = await callerClient.auth.getUser();
  if (userError || !user) return new Response("Unauthorized", { status: 401, headers: corsHeaders });

  const { ticket_id, message_id } = await req.json();
  if (!ticket_id || !message_id) return new Response("ticket_id and message_id are required", { status: 400, headers: corsHeaders });

  const db = createClient(url, serviceKey);
  const { data: message, error: msgError } = await db.from("messages").select("id,ticket_id,sender_id,sender_role,text,message_type").eq("id", message_id).eq("ticket_id", ticket_id).single();
  if (msgError || !message || message.sender_id !== user.id) return new Response("Forbidden", { status: 403, headers: corsHeaders });

  const { data: ticket, error: ticketError } = await db.from("tickets").select("id,client_id,service,address").eq("id", ticket_id).single();
  if (ticketError || !ticket) return new Response("Ticket not found", { status: 404, headers: corsHeaders });

  let recipientRole: string;
  let isAdmin = false;
  if (message.sender_role === "client") {
    if (ticket.client_id !== user.id) return new Response("Forbidden", { status: 403, headers: corsHeaders });
    recipientRole = "admin";
  } else if (message.sender_role === "admin" || message.sender_role === "system") {
    const { data: profile } = await db.from("profiles").select("is_admin").eq("user_id", user.id).maybeSingle();
    isAdmin = !!profile?.is_admin;
    if (!isAdmin) return new Response("Forbidden", { status: 403, headers: corsHeaders });
    recipientRole = "client";
  } else {
    return new Response("Unsupported sender role", { status: 400, headers: corsHeaders });
  }

  const query = db.from("push_subscriptions").select("id,endpoint,p256dh,auth,user_id,role,ticket_id").eq("role", recipientRole);
  const { data: subscriptions, error: subError } = recipientRole === "admin"
    ? await query.is("ticket_id", null)
    : await query.eq("ticket_id", ticket_id);
  if (subError) return new Response(subError.message, { status: 500, headers: corsHeaders });

  const publicKey = Deno.env.get("VAPID_PUBLIC_KEY")!;
  const privateKey = Deno.env.get("VAPID_PRIVATE_KEY")!;
  const subject = Deno.env.get("VAPID_SUBJECT") || "mailto:admin@example.com";
  webpush.setVapidDetails(subject, publicKey, privateKey);

  const preview = message.message_type === "image" ? "Отправлена фотография" : (message.text || "Новое сообщение").replace(/\s+/g, " ").slice(0, 130);
  const payload = JSON.stringify({
    title: recipientRole === "admin" ? "Новое сообщение от клиента" : "Ответ по вашей заявке",
    body: `${ticket.address ? ticket.address + " · " : ""}${preview}`,
    url: recipientRole === "admin" ? "admin.html" : `chat.html?ticket=${encodeURIComponent(ticket_id)}`,
    tag: `ticket-${ticket_id}`
  });

  const results = await Promise.all((subscriptions || []).map(async (sub) => {
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload);
      return null;
    } catch (error) {
      const status = error?.statusCode;
      if (status === 404 || status === 410) await db.from("push_subscriptions").delete().eq("id", sub.id);
      return String(error?.message || error);
    }
  }));
  return new Response(JSON.stringify({ sent: (subscriptions || []).length - results.filter(Boolean).length }), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});
