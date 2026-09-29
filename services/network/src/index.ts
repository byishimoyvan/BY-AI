export class NetworkService {
  async inventory() {
    return { devices: [] };
  }

  async inspect(host: string) {
    return { host, reachable: false };
  }
}
