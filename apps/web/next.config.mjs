/** @type {import('next').NextConfig} */

// Same-origin API: the browser talks to the web origin; `/api/*` is proxied to the API
// process so cookies stay first-party and there is no cross-site exposure (plan section 10).
const apiUrl = process.env.API_URL || 'http://127.0.0.1:4000';

const nextConfig = {
  distDir: process.env.NEXT_DIST_DIR || '.next',
  basePath: process.env.BASEPATH,
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${apiUrl}/api/:path*`
      }
    ];
  },
  async redirects() {
    return [
      {
        source: '/',
        destination: '/home',
        permanent: true,
        locale: false
      }
    ];
  }
};

export default nextConfig;
