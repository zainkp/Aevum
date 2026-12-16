import { createHandler } from './handler.ts';

Deno.serve(createHandler({
  supabaseUrl: Deno.env.get('SUPABASE_URL'),
  publishableKeys: Deno.env.get('SUPABASE_PUBLISHABLE_KEYS'),
  anonKey: Deno.env.get('SUPABASE_ANON_KEY'),
  pinataJwt: Deno.env.get('PINATA_JWT'),
  allowedOrigins: Deno.env.get('ALLOWED_ORIGINS'),
  rateLimitMode: Deno.env.get('SIGNING_RATE_LIMIT_MODE'),
}));
