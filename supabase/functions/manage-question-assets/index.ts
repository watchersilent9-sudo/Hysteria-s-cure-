
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  createRemoteJWKSet,
  jwtVerify
} from "https://deno.land/x/jose@v5.9.6/index.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

const ADMIN_UID = "RtaLjBtKSUgRnWB7ag06CLRCStM2";
const BUCKET = "learning-materials";
const MAX_BYTES = 5 * 1024 * 1024;

const ALLOWED_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif"
};

const jwks = createRemoteJWKSet(
  new URL(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
  )
);

Deno.serve(async (req) => {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json"
      }
    });

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ error: "Method not allowed." }, 405);
  }

  try {
    const projectId = Deno.env.get("FIREBASE_PROJECT_ID2");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!projectId || !supabaseUrl || !serviceKey) {
      return json({ error: "Server configuration is incomplete." }, 500);
    }

    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7)
      : "";

    if (!token) {
      return json({ error: "Authentication required." }, 401);
    }

    const { payload } = await jwtVerify(token, jwks, {
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId
    });

    if (payload.sub !== ADMIN_UID) {
      return json({ error: "Administrator access required." }, 403);
    }

    const form = await req.formData();
    const file = form.get("file");

    if (!(file instanceof File)) {
      return json({ error: "Image file is required." }, 400);
    }

    if (!ALLOWED_TYPES[file.type]) {
      return json({ error: "Use JPG, PNG, WEBP, or GIF." }, 415);
    }

    if (file.size < 1 || file.size > MAX_BYTES) {
      return json({ error: "Image must not exceed 5 MB." }, 413);
    }

    const questionNumber = String(
      form.get("questionNumber") || "unassigned"
    ).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "unassigned";

    const path =
      `question-assets/${payload.sub}/${questionNumber}-${crypto.randomUUID()}.${ALLOWED_TYPES[file.type]}`;

    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      }
    });

    const { error } = await supabase.storage
      .from(BUCKET)
      .upload(path, file, {
        contentType: file.type,
        upsert: false
      });

    if (error) {
      return json({ error: error.message }, 500);
    }

    const { data, error: signedError } = await supabase.storage
      .from(BUCKET)
      .createSignedUrl(path, 3600);

    if (signedError) {
      return json({ error: signedError.message, path }, 500);
    }

    return json({
      success: true,
      bucket: BUCKET,
      path,
      signedUrl: data.signedUrl
    });

  } catch (error) {
    console.error("manage-question-assets:", error);

    return json({
      error: "Upload failed. Check the image and administrator session."
    }, 500);
  }
});
