import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",          // small self-contained server for the Docker image
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        // OpenStreetMap tiles require a Referer (origin only is enough)
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ],
    }];
  },
};

export default nextConfig;
