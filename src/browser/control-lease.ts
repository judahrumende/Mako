// The browser runtime owns the lease for both local and relayed viewers.
export class BrowserControlLease {
  private lease?: { client: string; timer: NodeJS.Timeout; expires: number };
  constructor(private readonly onExpire: () => void, private readonly duration = 12000) {}

  claim(client: string) {
    if (!client || this.lease) throw new Error("Another viewer has control.");
    const timer = setTimeout(() => this.expire(), this.duration);
    timer.unref();
    const lease = { client, timer, expires: Date.now() + this.duration };
    this.lease = lease;
    return () => {
      if (this.lease !== lease) return false;
      this.release();
      return true;
    };
  }

  require(client: string) {
    if (this.lease && Date.now() >= this.lease.expires) this.expire();
    if (!this.lease || this.lease.client !== client) throw new Error("Exclusive owner control is required.");
  }

  renew(client: string) {
    this.require(client);
    const lease = this.lease!;
    clearTimeout(lease.timer);
    lease.expires = Date.now() + this.duration;
    lease.timer = setTimeout(() => this.expire(), this.duration);
    lease.timer.unref();
  }

  release() {
    if (this.lease) clearTimeout(this.lease.timer);
    this.lease = undefined;
  }

  private expire() {
    this.release();
    this.onExpire();
  }
}
