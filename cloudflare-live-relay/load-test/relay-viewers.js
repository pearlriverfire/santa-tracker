import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Trend, Rate } from 'k6/metrics';

const receivedMessages = new Counter('relay_messages_received');
const messageLatency = new Trend('relay_message_latency_ms');
const connectionFailures = new Rate('relay_connection_failures');

const RELAY_WS = __ENV.RELAY_WS || 'wss://pearl-river-santa-live-relay.mitchellgeissler.workers.dev/ws';
const ORIGIN = __ENV.ORIGIN || 'https://www.pearlriverfire.org';
const HOLD_SECONDS = Number(__ENV.HOLD_SECONDS || 60);

export const options = {
  vus: Number(__ENV.VUS || 25),
  duration: __ENV.DURATION || '1m',
  thresholds: {
    relay_connection_failures: ['rate<0.01'],
  },
};

export default function () {
  let connected = false;
  const response = ws.connect(RELAY_WS, {
    headers: { Origin: ORIGIN },
    tags: { endpoint: 'santa-live-relay-viewer' },
  }, (socket) => {
    socket.on('open', () => { connected = true; });
    socket.on('message', (raw) => {
      try {
        const message = JSON.parse(raw);
        if (message.type === 'location') {
          receivedMessages.add(1);
          const sentAt = Number(message.data?.updatedAt);
          if (Number.isFinite(sentAt) && sentAt > 0) {
            messageLatency.add(Math.max(0, Date.now() - sentAt));
          }
        }
      } catch (_) {
        // Ignore malformed/non-location messages in this test.
      }
    });
    socket.on('error', () => { connectionFailures.add(1); });
    socket.setTimeout(() => socket.close(), HOLD_SECONDS * 1000);
  });

  const ok = check(response, {
    'WebSocket handshake returned 101': (r) => r && r.status === 101,
  });
  connectionFailures.add(ok ? 0 : 1);
  if (!connected && (!response || response.status !== 101)) sleep(1);
}
