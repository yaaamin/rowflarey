import type { Presence, ServerMessage } from "../../shared/types";
import type { BaseInfo } from "../api";
import { Channel } from "./clientState";

export class BaseSync {
  readonly connection = new Channel();
  readonly cursors = new Channel();
  connected = false;
  presence: Presence[] = [];
  private socket?: WebSocket;
  private retry = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private ping?: ReturnType<typeof setInterval>;
  private sequence?: number;

  constructor(private readonly callbacks: {
    info: () => BaseInfo;
    refresh: () => Promise<void>;
    revoke: (reload: boolean) => void;
    receive: (message: ServerMessage) => void;
  }) {}

  connect() {
    const info = this.callbacks.info();
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const params = new URLSearchParams({ sync: "1", user: info.me.id, role: info.role, version: String(info.schema.version) });
    if (this.sequence !== undefined) params.set("after", String(this.sequence));
    const ws = new WebSocket(`${proto}//${location.host}/api/bases/${info.base.id}/ws?${params}`);
    this.socket = ws;
    ws.onopen = () => {
      if (ws !== this.socket) return;
      if (this.retry) void this.callbacks.refresh();
      this.retry = 0;
      this.connected = true;
      this.ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('{"type":"ping"}'), 25000);
      this.connection.notify();
    };
    ws.onmessage = event => {
      if (ws !== this.socket) return;
      let msg: ServerMessage;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === "sync") {
        if (msg.authorityChanged) return this.callbacks.revoke(true);
        this.sequence = msg.seq;
      } else if (msg.type === "checkpoint") {
        if (this.sequence !== undefined && msg.seq > this.sequence) {
          if (msg.seq !== this.sequence + 1) ws.close(4000, "Sequence gap");
          else this.sequence = msg.seq;
        }
        return;
      } else if (msg.type === "presence" || msg.type === "cursor") {
        if (msg.type === "presence") this.presence = msg.users;
        else this.presence = [...this.presence.filter(p => p.sid !== msg.user.sid), msg.user];
        this.cursors.notify();
        return;
      }
      this.callbacks.receive(msg);
    };
    ws.onclose = event => {
      if (ws !== this.socket) return;
      this.disconnect();
      if (event.code === 4403) return this.callbacks.revoke(false);
      // Browsers hide a rejected upgrade's HTTP status.
      if (event.code === 1006) void this.callbacks.refresh();
      this.timer = setTimeout(() => this.connect(), Math.min(15000, 500 * 2 ** this.retry++));
    };
  }

  private disconnect() {
    clearInterval(this.ping);
    this.socket = undefined;
    this.connected = false;
    this.presence = [];
    this.connection.notify();
    this.cursors.notify();
  }

  close() {
    clearTimeout(this.timer);
    this.socket?.close();
    this.disconnect();
  }

  sendCursor(tableId?: string, rowId?: number, fieldId?: string) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: "cursor", tableId, rowId, fieldId }));
  }
}
