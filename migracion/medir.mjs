import { chromium } from 'playwright';
const nav = await chromium.launch({ channel: 'msedge', headless: true });
const p = await (await nav.newContext({ viewport: { width: 1366, height: 950 }, locale: 'es-CO' })).newPage();
await p.goto('http://127.0.0.1:8787');
await p.waitForSelector('#login.visible');
await p.fill('#login-pass', 'gastos-local');
await p.click('#form-login button');
await p.waitForSelector('#res-tarjetas .tarjeta');
await p.click('nav button[data-vista="mensajeria"]');
await p.waitForSelector('#calendario .cal-dia');
await p.waitForTimeout(400);
const m = await p.evaluate(() => {
  const cc = document.querySelector('.contenedor-cal');
  const cal = document.querySelector('#calendario');
  const prin = document.querySelector('.men-principal');
  return {
    mainW: document.querySelector('main').clientWidth,
    principalW: prin.clientWidth,
    contenedorClient: cc.clientWidth, contenedorScroll: cc.scrollWidth,
    calScroll: cal.scrollWidth,
  };
});
console.log(JSON.stringify(m));
await nav.close();
