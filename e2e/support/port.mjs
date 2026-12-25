import net from 'node:net';

export function getLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not allocate a local fixture port'));
        return;
      }
      server.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}
