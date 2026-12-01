/**
 * Installing an add-on from a .zip: the endpoint and the answers, the same words as Mission
 * Control's. The zip is checked by the server at once and installed at its next restart
 * (POST /api/catalog/addons; docs/satellites/README.md, "Add-ons").
 */

/** The address a picked zip is streamed to; the file's name only shows in the server's messages. */
export function installUrl(baseUrl: string, fileName: string): string {
  return `${baseUrl}/api/catalog/addons?name=${encodeURIComponent(fileName)}`;
}

/** What the person reads after sending: what will be installed and that a restart does it, or why not. */
export function describeInstall(status: number, payload: any): string {
  if (status === 200 && payload && typeof payload.name === 'string') {
    return (
      `${payload.name} ${payload.version} (${payload.type} add-on) is ready. ` +
      `Restart StarCore to ${payload.update ? 'update' : 'install'} it.`
    );
  }
  if (payload && typeof payload.error === 'string') {
    return payload.error;
  }
  return status ? `Sending the add-on failed (status ${status}).` : 'Sending the add-on failed.';
}
