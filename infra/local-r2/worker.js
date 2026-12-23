// Wrangler needs a Worker to run. The bucket is served by its S3 endpoint.
export default { fetch: () => new Response('Local bucket') };
