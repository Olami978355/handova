Deno.serve((req: Request) => {
  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type, x-cron-secret",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
  };

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  return new Response(
    JSON.stringify({
      success: false,
      code: "AUTOMATIC_LAWYER_REFUNDS_DISABLED",
      message:
        "Automatic lawyer refunds are disabled. Refund requests require individual review and an approved payment-provider refund process.",
    }),
    {
      status: 410,
      headers: corsHeaders,
    },
  );
});
