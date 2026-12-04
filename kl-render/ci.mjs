// Public-CI wrapper for the render worker. The repo and its logs are public, so NOTHING from an order may reach stdout/stderr:
// the render runs in a child whose stdio is discarded; the parent prints only fixed strings. Details live in the Studio Worker (private).
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (process.env.KLR_CHILD === '1') {
  let code = 'failed';
  try {
    const { runWorker } = await import('./render/worker.mjs');
    const s = await runWorker({ studioUrl: process.env.STUDIO_URL, studioSecret: process.env.RENDER_CALLBACK_SECRET, log: () => {} });
    code = s.errors || s.qcFailed ? 'attention' : 'ok';
  } catch (e) { code = e && e.message === 'bad_token' ? 'auth' : 'failed'; }
  process.send({ code }, () => process.exit(0));
} else {
  const MSG = { ok: 'ok', attention: 'finished; check the private Studio logs', auth: 'FAILED: callback secret rejected', failed: 'FAILED (details withheld: public log)' };
  let code = 'failed';
  if (!process.env.STUDIO_URL || !process.env.RENDER_CALLBACK_SECRET) { console.log('render run: FAILED: repo secrets missing'); process.exit(1); }
  const child = fork(fileURLToPath(import.meta.url), [], { env: { ...process.env, KLR_CHILD: '1' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  child.on('message', m => { if (m && Object.hasOwn(MSG, m.code)) code = m.code; });
  child.on('exit', () => { console.log('render run: ' + MSG[code]); process.exit(code === 'ok' || code === 'attention' ? 0 : 1); });
}
