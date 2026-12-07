import { createApp } from './app.js';
import { PulseService } from './service.js';

const svc = new PulseService();
setInterval(() => svc.sweep(), 1000).unref(); // auto-end at zero even without heartbeats
const port = Number(process.env.PORT ?? 3000);
createApp(svc).listen(port, '0.0.0.0', () => console.log(`Pulse API on :${port}`));
