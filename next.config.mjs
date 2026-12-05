const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
let supabaseImageHost = null;
try {
  if (supabaseUrl) supabaseImageHost = new URL(supabaseUrl).hostname;
} catch {
  // Invalid URLs are reported by the existing Supabase configuration checks.
}

const nextConfig = {
  images: {
    remotePatterns: supabaseImageHost
      ? [{ protocol: "https", hostname: supabaseImageHost, pathname: "/storage/v1/object/sign/**" }]
      : [],
  },
  turbopack: {
    root: process.cwd(),
  },
};
export default nextConfig;

