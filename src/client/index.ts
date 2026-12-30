import { count } from '../core/util.ts';
export interface Net { post(url: string, body: FormData): Promise<Response>; get(url: string): Promise<Response>; go(url: string): void }
const jpeg = (c: HTMLCanvasElement, q: number) => new Promise<Blob>((ok, ng) => c.toBlob((b) => (b ? ok(b) : ng(new Error('画像を作れませんでした'))), 'image/jpeg', q));
async function jpegUnder(c: HTMLCanvasElement, max: number): Promise<Blob> { for (let q = 0.86; q > 0.2; q -= 0.12) { const b = await jpeg(c, q); if (b.size <= max) return b; } throw new Error('画像を小さくできませんでした'); }
const load = async (f: File) => { try { return await createImageBitmap(f, { imageOrientation: 'from-image' }); } catch { throw new Error('この画像は開けませんでした。JPEGかPNGの画像でお試しください。'); } };

/** 画面の動き。戻り値を呼ぶと止まる */
export function start(root: Document | ShadowRoot, net: Net): () => void {
  const stops: (() => void)[] = [], $$ = <T extends HTMLElement>(q: string) => [...root.querySelectorAll<T>(q)];
  // 元に戻せない操作の前に、もう一度聞く
  for (const f of $$<HTMLFormElement>('form[data-confirm]')) f.addEventListener('submit', (e) => {
    if (f.dataset.ok) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const d = document.createElement('dialog'), p = document.createElement('p'), row = document.createElement('div'); p.textContent = f.dataset.confirm!;
    const b = (t: string, cls: string, fn: () => void) => { const x = document.createElement('button'); x.type = 'button'; x.textContent = t; x.className = cls; x.onclick = fn; row.appendChild(x); };
    b('やめる', 'btn line', () => d.close()); b('進む', 'btn', () => { f.dataset.ok = '1'; d.close(); f.requestSubmit(); delete f.dataset.ok; });
    d.appendChild(p); d.appendChild(row); f.parentElement!.insertBefore(d, f.nextSibling); d.onclose = () => d.remove(); d.showModal();
  }, true);
  // 2度押しで同じものを2つ送らない。送れなかったときのために、少したったら押せるようにする
  for (const f of $$<HTMLFormElement>('form[method=post]:not([data-mask]):not([data-photo])')) f.addEventListener('submit', (e) => {
    if (f.dataset.busy) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    f.dataset.busy = '1'; setTimeout(() => delete f.dataset.busy, 5000);
  }, true);
  const upload = (f: HTMLFormElement, url: string, make: () => Promise<FormData>) => {
    const btn = f.querySelector<HTMLButtonElement>('button:not([type=button])')!, err = f.querySelector<HTMLElement>('[data-error]')!, fail = (t: string) => { err.textContent = t; err.hidden = false; };
    f.addEventListener('submit', async (e) => {
      e.preventDefault(); e.stopImmediatePropagation(); btn.disabled = true; err.hidden = true;
      try { const j = (await (await net.post(url, await make())).json()) as { to?: string; error?: string }; if (j.to) return net.go(j.to); fail(j.error ?? '送れませんでした。'); }
      catch (x) { fail(x instanceof Error && /[ぁ-ん]/.test(x.message) ? x.message : '送れませんでした。通信の状態を確かめてください。'); }
      btn.disabled = false;
    }, true);
    return { btn, fail };
  };
  // 書類の画像。塗りつぶした画像だけを送る
  for (const f of $$<HTMLFormElement>('form[data-mask]')) {
    const cv = f.querySelector('canvas')!, box = f.querySelector<HTMLElement>('.maskbox')!, g = cv.getContext('2d')!; type R = [number, number, number, number];
    let img: ImageBitmap | null = null, rects: R[] = [], cur: R | null = null;
    const draw = () => { if (!img) return; g.drawImage(img, 0, 0, cv.width, cv.height); g.fillStyle = '#000'; for (const r of cur ? [...rects, cur] : rects) g.fillRect(...r); };
    const { btn, fail } = upload(f, f.dataset.mask!, async () => { if (!rects.length) throw new Error('氏名、住所、顔、番号を隠してから送ってください。'); const d = new FormData(f); d.delete('doc_file'); d.set('image', await jpegUnder(cv, 600_000), 'a.jpg'); return d; });
    f.querySelector('input[type=file]')!.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0]; if (!file) return;
      try { img = await load(file); } catch (x) { return fail((x as Error).message); }
      const s = Math.min(1, 1400 / Math.max(img.width, img.height)); cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s); rects = []; box.hidden = false; btn.disabled = false; draw();
    });
    const at = (e: PointerEvent): [number, number] => { const r = cv.getBoundingClientRect(); return [((e.clientX - r.left) * cv.width) / r.width, ((e.clientY - r.top) * cv.height) / r.height]; };
    cv.addEventListener('pointerdown', (e) => { cur = [...at(e), 0, 0]; cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', (e) => { if (!cur) return; const [x, y] = at(e); cur[2] = x - cur[0]; cur[3] = y - cur[1]; draw(); });
    const up = () => { if (cur && Math.abs(cur[2]) > 6 && Math.abs(cur[3]) > 6) rects.push(cur); cur = null; draw(); }; cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    f.querySelector('[data-undo]')!.addEventListener('click', () => { rects.pop(); draw(); });
  }
  for (const f of $$<HTMLFormElement>('form[data-photo]')) {
    const cv = f.querySelector('canvas')!, box = f.querySelector<HTMLElement>('.maskbox')!;
    const { btn, fail } = upload(f, f.dataset.photo!, async () => { const d = new FormData(); d.set('image', await jpegUnder(cv, 300_000), 'p.jpg'); return d; });
    f.querySelector('input[type=file]')!.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0]; if (!file) return;
      try { const i = await load(file), s = Math.min(i.width, i.height); cv.width = cv.height = Math.min(1000, s); cv.getContext('2d')!.drawImage(i, (i.width - s) / 2, (i.height - s) / 2, s, s, 0, 0, cv.width, cv.height); } catch (x) { return fail((x as Error).message); }
      box.hidden = false; btn.disabled = false;
    });
  }
  // 「変だと思うところ」の文字数。サーバーと同じ数え方をする
  for (const t of $$<HTMLTextAreaElement>('textarea[data-min]')) {
    const out = t.nextElementSibling!, min = Number(t.dataset.min), max = Number(t.dataset.max);
    const show = () => { const n = count(t.value); out.textContent = `${n} / ${max}${n && n < min ? ` あと${min - n}文字` : n > max ? ` ${n - max}文字多いです` : ''}`; }; t.addEventListener('input', show); show();
  }
  // 2つ目と3つ目の欄は、押したときに出す
  for (const b of $$<HTMLButtonElement>('button[data-more]')) {
    const boxes = $$('[data-extra]'), empty = () => boxes.filter((x) => x.hidden); for (const x of boxes) x.hidden = !x.querySelector('textarea')!.value; b.hidden = !empty().length;
    b.addEventListener('click', () => { const x = empty()[0]; if (x) { x.hidden = false; x.querySelector('textarea')!.focus(); } b.hidden = !empty().length; });
  }
  // 会話を開いて見ている間だけ、新着を確かめる
  for (const list of $$('[data-chat]')) {
    const down = () => { list.lastElementChild?.scrollIntoView({ block: 'end' }); }; let busy = false;
    const check = async () => {
      if (busy || document.visibilityState !== 'visible' || !list.isConnected) return; busy = true;
      try {
        const seq = [...list.querySelectorAll<HTMLElement>('[data-seq]')].at(-1)?.dataset.seq ?? '0', day = [...list.querySelectorAll<HTMLElement>('[data-day]')].at(-1)?.dataset.day ?? '', r = await net.get(`${list.dataset.chat}?after=${seq}&day=${day}`);
        if (r.status === 410 || r.redirected) return net.go(list.dataset.chat!.replace(/\/new$/, '')); // 「この会話は終わりました」が出る
        if (r.status === 200) { list.insertAdjacentHTML('beforeend', await r.text()); down(); }
      } catch { /* 次の回で確かめる */ } finally { busy = false; }
    };
    const t = setInterval(() => void check(), 20_000); document.addEventListener('visibilitychange', check);
    stops.push(() => { clearInterval(t); document.removeEventListener('visibilitychange', check); }); requestAnimationFrame(down);
  }
  for (const x of $$('.pickmsgs')) requestAnimationFrame(() => { x.scrollTop = x.scrollHeight; }); // 新しい会話から見せる
  for (const t of $$<HTMLTextAreaElement>('.composer textarea')) t.addEventListener('input', () => { t.style.height = 'auto'; t.style.height = `${Math.min(140, t.scrollHeight + 2)}px`; });
  return () => stops.forEach((s) => s());
}
