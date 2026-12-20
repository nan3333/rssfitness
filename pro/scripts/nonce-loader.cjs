// The hosting layer can drop both standard CSP request headers. Keep Next's
// nonce grammar intact and read the same proxy-generated trial from an
// internal header. Fail the build on framework changes instead of guessing.
module.exports = function nonceLoader(source) {
  const marker = "const csp = headers['content-security-policy'] || headers['content-security-policy-report-only'];";
  if (!/[\\/]next[\\/]dist[\\/](?:esm[\\/])?server[\\/]app-render[\\/]get-script-nonce-from-header\.js$/.test(this.resourcePath)
      || source.split(marker).length !== 2) throw Error("Review the Next script nonce adapter");
  return source.replace(marker, "const csp = headers['x-rss-script-policy'] || headers['content-security-policy'] || headers['content-security-policy-report-only'];");
};
