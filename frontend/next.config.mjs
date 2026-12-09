const origin = (process.env.GHOSTGRID_API_ORIGIN || 'http://127.0.0.1:8000').replace(/\/$/, '');
export default {
  async rewrites() {
    return [{ source: '/api/:path*', destination: origin + '/api/:path*' }];
  },
};
