import { createClient } from 'npm:@supabase/supabase-js@2';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'npm:fflate@0.8.2';

// Ninguna clave va en el código. Están en los secretos de Supabase:
//   TELEGRAM_BOT_TOKEN       -> token del bot (BotFather)
//   TELEGRAM_WEBHOOK_SECRET  -> clave que Telegram envía en cada aviso
const WEBHOOK_URL = 'https://wzodisidcsvbsbdyzkty.supabase.co/functions/v1/telegram-webhook';
const SECRETO = Deno.env.get('TELEGRAM_WEBHOOK_SECRET') ?? '';
const DIAS_GARANTIA = 12;

const TOKEN = () => Deno.env.get('TELEGRAM_BOT_TOKEN') ?? '';
const API = (metodo, datos) => fetch(`https://api.telegram.org/bot${TOKEN()}/${metodo}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(datos),
}).then(r => r.json());
const db = () => createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));

const chatsRegistrados = async () => {
  const { data } = await db().from('telegram_contactos').select('chat_id');
  return (data || []).map(c => String(c.chat_id));
};
const esRegistrado = async (chatId) => (await chatsRegistrados()).includes(String(chatId));
const avisarATodos = async (texto) => {
  for (const chat_id of await chatsRegistrados()) await API('sendMessage', { chat_id, text: texto });
};
const hoyColombia = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
const diasDesde = (fecha) => Math.floor((Date.now() - new Date(fecha).getTime()) / 86400000);

const BOTON_ENTREGADO = (n) => ({ inline_keyboard: [[{ text: '📦 Entregado', callback_data: 'entregado:' + n }]] });
const BOTON_GARANTIA = (n) => ({ inline_keyboard: [[{ text: '🛡️ Garantía', callback_data: 'garantia:' + n }]] });
const BOTON_RESUELTA = (id) => ({ inline_keyboard: [[{ text: '✅ Resuelta', callback_data: 'resuelta:' + id }]] });
const SIN_BOTONES = { inline_keyboard: [] };

const cambiarBotones = (cq, markup) => cq.message
  ? API('editMessageReplyMarkup', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: markup })
  : Promise.resolve();

// ---------- Pagado / Entregado ----------
async function marcarPagado(cq, numero) {
  const { data, error } = await db().from('pedidos')
    .update({ estado: 'confirmado', estado_pago: 'pagado' })
    .eq('numero', numero).eq('estado', 'pendiente').select('numero');
  if (error) return 'No se pudo marcar como pagado. Intenta de nuevo.';
  if (data && data.length > 0) {
    await cambiarBotones(cq, BOTON_ENTREGADO(numero));
    await avisarATodos(numero + ' 💰 pagado. Cuando lo entregues, toca 📦 Entregado.');
    return numero + ' marcado como pagado.';
  }
  const { data: p } = await db().from('pedidos').select('estado,estado_pago').eq('numero', numero).maybeSingle();
  if (!p) return numero + ' no existe.';
  if (p.estado === 'entregado') { await cambiarBotones(cq, BOTON_GARANTIA(numero)); return numero + ' ya estaba entregado.'; }
  if (p.estado === 'cancelado') { await cambiarBotones(cq, SIN_BOTONES); return numero + ' está cancelado.'; }
  await cambiarBotones(cq, BOTON_ENTREGADO(numero));
  return numero + ' ya estaba pagado.';
}

async function marcarEntregado(cq, numero) {
  const { data: p, error } = await db().from('pedidos').select('estado,estado_pago').eq('numero', numero).maybeSingle();
  if (error) return 'No se pudo revisar el pedido. Intenta de nuevo.';
  if (!p) return numero + ' no existe.';
  if (p.estado === 'entregado') { await cambiarBotones(cq, BOTON_GARANTIA(numero)); return numero + ' ya estaba entregado.'; }
  if (p.estado === 'cancelado') { await cambiarBotones(cq, SIN_BOTONES); return numero + ' está cancelado.'; }
  if (p.estado === 'pendiente' && p.estado_pago !== 'pagado') return 'Primero marca 💰 Pagado en ' + numero + '.';
  const { error: e2 } = await db().from('pedidos')
    .update({ estado: 'entregado', estado_pago: 'pagado', fecha_entrega: hoyColombia() })
    .eq('numero', numero).neq('estado', 'entregado');
  if (e2) return 'No se pudo marcar como entregado. Intenta de nuevo.';
  await cambiarBotones(cq, BOTON_GARANTIA(numero));
  await avisarATodos(numero + ' 📦 entregado. ¡Pedido cerrado!');
  return numero + ' marcado como entregado.';
}

// ---------- Garantías ----------
const PREGUNTA = (n) => '🛡️ Garantía ' + n + '\n¿Qué falla tiene el producto? Responde a este mensaje.';

async function pedirFalla(chatId, numero) {
  const { data: p } = await db().from('pedidos').select('id').eq('numero', numero).maybeSingle();
  if (!p) { await API('sendMessage', { chat_id: chatId, text: numero + ' no existe.' }); return numero + ' no existe.'; }
  await API('sendMessage', {
    chat_id: chatId, text: PREGUNTA(numero),
    reply_markup: { force_reply: true, input_field_placeholder: 'Ej: no carga el estuche' },
  });
  return 'Escribe la falla de ' + numero;
}

async function registrarGarantia(chatId, numero, falla) {
  const { data: p } = await db().from('pedidos').select('id').eq('numero', numero).maybeSingle();
  if (!p) return API('sendMessage', { chat_id: chatId, text: numero + ' no existe.' });
  const { data: g, error } = await db().from('garantias')
    .insert({ pedido_id: p.id, numero_pedido: numero, falla: falla.trim() }).select('id').single();
  if (error || !g) return API('sendMessage', { chat_id: chatId, text: 'No se pudo guardar la garantía. Intenta de nuevo.' });
  return API('sendMessage', {
    chat_id: chatId,
    text: '🛡️ Garantía registrada para ' + numero + ':\n“' + falla.trim() + '”\n\nCuando la soluciones, toca ✅ Resuelta.',
    reply_markup: BOTON_RESUELTA(g.id),
  });
}

async function marcarResuelta(cq, id) {
  const { data, error } = await db().from('garantias')
    .update({ estado: 'resuelta', resuelto_en: new Date().toISOString() })
    .eq('id', id).eq('estado', 'abierta').select('numero_pedido');
  if (error) return 'No se pudo marcar como resuelta. Intenta de nuevo.';
  await cambiarBotones(cq, SIN_BOTONES);
  if (!data || data.length === 0) return 'Esa garantía ya estaba resuelta.';
  return 'Garantía de ' + data[0].numero_pedido + ' resuelta.';
}

async function listarGarantias(chatId) {
  const { data } = await db().from('garantias').select('id,numero_pedido,falla,creado_en')
    .eq('estado', 'abierta').order('creado_en', { ascending: true });
  if (!data || data.length === 0) return API('sendMessage', { chat_id: chatId, text: 'No tienes garantías abiertas 🎉' });
  for (const g of data) {
    const dias = diasDesde(g.creado_en);
    const alerta = dias > DIAS_GARANTIA ? ' ⚠️ más de ' + DIAS_GARANTIA + ' días' : '';
    await API('sendMessage', {
      chat_id: chatId,
      text: '🛡️ ' + g.numero_pedido + ' · abierta hace ' + dias + ' día(s)' + alerta + '\nFalla: ' + g.falla,
      reply_markup: BOTON_RESUELTA(g.id),
    });
  }
}

// ---------- Informe de ventas ----------
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const NOMBRE_PAGO = { contado: 'Efectivo', transferencia: 'Transferencia', sistecredito: 'Sistecrédito', bold: 'Bold (pago en línea)' };
const NOMBRE_CANAL = { pagina: 'Página de pedidos', shopify: 'Tienda Shopify', web: 'Web', manual: 'Manual', agente_whatsapp: 'Agente WhatsApp', agente_instagram: 'Agente Instagram' };
const dinero = (n) => '$ ' + Math.round(Number(n) || 0).toLocaleString('es-CO');
const dosDigitos = (n) => String(n).padStart(2, '0');

// Mes pedido en el comando: /ventas  ·  /ventas noviembre  ·  /ventas 2026-11
const mesDelComando = (texto) => {
  const arg = String(texto || '').replace(/^\/ventas\S*/i, '').trim().toLowerCase();
  const [a, m] = hoyColombia().split('-').map(Number);
  if (!arg) return { anio: a, mes: m };
  const iso = arg.match(/^(\d{4})-(\d{1,2})$/);
  if (iso) { const mes = Number(iso[2]); return mes >= 1 && mes <= 12 ? { anio: Number(iso[1]), mes } : null; }
  if (arg.length >= 3) {
    const idx = MESES.findIndex(x => x.startsWith(arg.slice(0, 3)));
    if (idx >= 0) { const mes = idx + 1; return { anio: mes > m ? a - 1 : a, mes }; }
  }
  return null;
};

// Límites del mes en hora de Colombia (UTC-5)
const rangoMes = ({ anio, mes }) => {
  const sig = mes === 12 ? { anio: anio + 1, mes: 1 } : { anio, mes: mes + 1 };
  return {
    desde: anio + '-' + dosDigitos(mes) + '-01T00:00:00-05:00',
    hasta: sig.anio + '-' + dosDigitos(sig.mes) + '-01T00:00:00-05:00',
  };
};

const fechaCorta = (iso) => new Date(iso).toLocaleDateString('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: '2-digit', year: 'numeric' });
const unCliente = (p) => (Array.isArray(p.clientes) ? p.clientes[0] : p.clientes);
const productosDe = (p) => (p.detalle_pedido || []).map(d => {
  const esp = Object.values(d.especificaciones || {}).filter(Boolean).join(', ');
  return d.cantidad + 'x ' + d.nombre_producto + (esp ? ' (' + esp + ')' : '');
}).join(' | ');

const celda = (v) => { const s = String(v ?? ''); return /[";\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

// CSV para Excel (separador ; y tildes correctas)
const aCsv = (pedidos) => {
  const cab = ['Fecha', 'Pedido', 'Canal', 'Cliente', 'Forma de pago', 'Productos', 'Subtotal', 'Descuento', 'Envío', 'Total', 'Estado'];
  const filas = pedidos.map(p => [
    fechaCorta(p.creado_en), p.numero, NOMBRE_CANAL[p.canal] ?? p.canal, unCliente(p)?.nombre ?? '',
    NOMBRE_PAGO[p.forma_pago] ?? p.forma_pago, productosDe(p),
    p.subtotal, p.descuento, p.costo_envio, p.total, ESTADOS[p.estado] ?? p.estado,
  ]);
  return csvDe(cab, filas);
};

const sumar = (arr, f) => arr.reduce((s, p) => s + (Number(f(p)) || 0), 0);
const agrupar = (pedidos, clave, nombres) => {
  const g = {};
  for (const p of pedidos) {
    const k = nombres[p[clave]] ?? p[clave];
    g[k] = g[k] || { n: 0, total: 0 };
    g[k].n++; g[k].total += Number(p.total) || 0;
  }
  return Object.entries(g).sort((a, b) => b[1].total - a[1].total);
};

const resumenVentas = (pedidos, { anio, mes }) => {
  const lineas = ['📊 Ventas de ' + MESES[mes - 1] + ' ' + anio, ''];
  if (pedidos.length === 0) {
    lineas.push('Todavía no hay pedidos en este mes.');
  } else {
    const pend = pedidos.filter(p => p.estado === 'pendiente');
    lineas.push('Pedidos: ' + pedidos.length + (pend.length > 0 ? '  (✅ pagados ' + (pedidos.length - pend.length) + ' · ⏳ sin marcar como pagados ' + pend.length + ')' : ''));
    lineas.push('Total vendido: ' + dinero(sumar(pedidos, p => p.total)));
    lineas.push('   Productos: ' + dinero(sumar(pedidos, p => p.subtotal)));
    if (sumar(pedidos, p => p.descuento) > 0) lineas.push('   Descuentos: -' + dinero(sumar(pedidos, p => p.descuento)));
    if (sumar(pedidos, p => p.costo_envio) > 0) lineas.push('   Envíos: ' + dinero(sumar(pedidos, p => p.costo_envio)));
    if (pend.length > 0) lineas.push('   De ese total, pedidos ⏳ sin marcar como pagados: ' + dinero(sumar(pend, p => p.total)));
    lineas.push('', 'Por forma de pago:');
    for (const [k, v] of agrupar(pedidos, 'forma_pago', NOMBRE_PAGO)) lineas.push('• ' + k + ': ' + v.n + ' · ' + dinero(v.total));
    lineas.push('', 'Por canal:');
    for (const [k, v] of agrupar(pedidos, 'canal', NOMBRE_CANAL)) lineas.push('• ' + k + ': ' + v.n + ' · ' + dinero(v.total));
  }
  lineas.push('', 'Cuenta todos los pedidos que no están cancelados. Los ⏳ todavía no se han marcado como pagados. El mes se toma por la fecha en que se hizo el pedido.');
  return lineas.join('\n');
};

// CSV con BOM (para que Excel lea las tildes) y separador ;
const csvDe = (cab, filas) => '\uFEFF' + [cab, ...filas].map(f => f.map(celda).join(';')).join('\r\n') + '\r\n';

const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const fechaDia = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }); // AAAA-MM-DD
const etiquetaDia = (dia) => {
  const [a, m, d] = dia.split('-').map(Number);
  return DIAS[new Date(Date.UTC(a, m - 1, d)).getUTCDay()] + ' ' + dosDigitos(d) + '/' + dosDigitos(m);
};
const opcionesDe = (d) => Object.values(d.especificaciones || {}).filter(Boolean).join(', ');

// Una fila por producto vendido, para pasar a la contabilidad
const aCsvProductos = (pedidos) => {
  const cab = ['Fecha', 'Pedido', 'Producto', 'Opciones', 'Cantidad', 'Precio unitario', 'Total línea', 'Canal', 'Forma de pago', 'Estado'];
  const filas = [];
  for (const p of pedidos) {
    for (const d of (p.detalle_pedido || [])) {
      filas.push([
        fechaCorta(p.creado_en), p.numero, d.nombre_producto, opcionesDe(d), d.cantidad, d.precio_unitario,
        (Number(d.cantidad) || 0) * (Number(d.precio_unitario) || 0),
        NOMBRE_CANAL[p.canal] ?? p.canal, NOMBRE_PAGO[p.forma_pago] ?? p.forma_pago, ESTADOS[p.estado] ?? p.estado,
      ]);
    }
  }
  return csvDe(cab, filas);
};

// Lista día por día (en varios mensajes si es larga, porque Telegram limita el tamaño)
const ventasPorDia = (pedidos, { anio, mes }, limite = 3500) => {
  const dias = {};
  for (const p of pedidos) { const k = fechaDia(p.creado_en); (dias[k] = dias[k] || []).push(p); }
  const bloques = Object.keys(dias).sort().map(k => {
    const ps = dias[k];
    const cab = etiquetaDia(k) + ' · ' + ps.length + (ps.length === 1 ? ' pedido' : ' pedidos') + ' · ' + dinero(sumar(ps, p => p.total));
    const lin = ps.map(p => '• ' + (p.estado === 'pendiente' ? '⏳ ' : '') + p.numero + ' · ' + ((p.detalle_pedido || []).map(d => d.cantidad + 'x ' + d.nombre_producto + (opcionesDe(d) ? ' (' + opcionesDe(d) + ')' : '')).join(', ') || 'sin detalle') + ' · ' + dinero(p.total));
    return cab + '\n' + lin.join('\n');
  });
  const titulo = '📅 Ventas por día · ' + MESES[mes - 1] + ' ' + anio;
  const pie = 'Cada total incluye envío y descuentos.';
  const mensajes = [];
  let actual = titulo;
  for (const b of bloques) {
    if ((actual + '\n\n' + b).length > limite) { mensajes.push(actual); actual = '(continúa)'; }
    actual += '\n\n' + b;
  }
  mensajes.push(actual + '\n\n' + pie);
  return mensajes;
};

// ---------- Excel del mes (formato de la hoja de contabilidad) ----------
const MES3 = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
// Bloques de la hoja: columnas (fecha, producto, ingreso), costo, gastos y utilidad, filas con espacio y celdas de total.
// (K12 es la fila de totales de una tabla de Excel: no se toca.)
const BLOQUES = [
  { cols: ['A', 'B', 'C'], costo: 'D', gastos: 'E', util: 'F', desde: 4, hasta: 11, totales: [['C', 12], ['D', 12], ['F', 12]] },
  { cols: ['H', 'I', 'J'], costo: 'K', gastos: 'L', util: 'M', desde: 4, hasta: 11, totales: [['J', 12], ['M', 12]] },
  { cols: ['P', 'Q', 'R'], costo: 'S', gastos: 'T', util: 'U', desde: 5, hasta: 12, totales: [['R', 13], ['S', 13], ['U', 13]] },
];
const ESTADOS = { pendiente: 'Pendiente de pago', confirmado: 'Pagado', entregado: 'Entregado' };
const CAPACIDAD = BLOQUES.reduce((s, b) => s + (b.hasta - b.desde + 1), 0);

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const colNum = (col) => col.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const textoDia = (dia) => { const [, m, d] = dia.split('-').map(Number); return d + ' de ' + MES3[m - 1]; };

// Una línea por producto vendido (si un pedido no trae detalle, una línea con su subtotal para no perder ingreso)
function lineasDeVentas(pedidos) {
  const lineas = [];
  const ordenados = [...pedidos].sort((a, b) => new Date(a.creado_en) - new Date(b.creado_en));
  for (const p of ordenados) {
    const dia = fechaDia(p.creado_en);
    const det = (p.detalle_pedido && p.detalle_pedido.length) ? p.detalle_pedido
      : [{ cantidad: 1, nombre_producto: 'Pedido sin detalle', precio_unitario: p.subtotal, especificaciones: {} }];
    det.forEach((d, i) => {
      const cant = Number(d.cantidad) || 0, precio = Number(d.precio_unitario) || 0;
      const prod = Array.isArray(d.productos) ? d.productos[0] : d.productos;
      const costoUnit = d.costo_unitario ?? prod?.costo ?? null;
      lineas.push({
        estado: p.estado, costoLinea: costoUnit == null ? null : cant * Number(costoUnit),
        dia, pedido: p.numero, producto: d.nombre_producto, opciones: opcionesDe(d), cantidad: cant, precio, totalLinea: cant * precio,
        canal: p.canal, pago: p.forma_pago, primera: i === 0,
        envio: Number(p.costo_envio) || 0, descuento: Number(p.descuento) || 0, totalPedido: Number(p.total) || 0,
      });
    });
  }
  return lineas;
}

// Reemplaza (o crea) una celda conservando su formato (atributo s)
function ponerCelda(xml, ref, nuevo) {
  const fila = Number(ref.match(/\d+/)[0]);
  const construir = (s) => {
    const sAttr = s ? ' s="' + s + '"' : '';
    if (nuevo.f) return '<c r="' + ref + '"' + sAttr + '><f>' + esc(nuevo.f) + '</f></c>';
    if (typeof nuevo.v === 'number') return '<c r="' + ref + '"' + sAttr + ' t="n"><v>' + nuevo.v + '</v></c>';
    return '<c r="' + ref + '"' + sAttr + ' t="inlineStr"><is><t xml:space="preserve">' + esc(nuevo.v) + '</t></is></c>';
  };
  const re = new RegExp('<c r="' + ref + '"([^>]*?)(?:/>|>[\\s\\S]*?</c>)');
  const m = xml.match(re);
  if (m) {
    const s = (m[1].match(/\ss="(\d+)"/) || [])[1];
    return xml.replace(re, () => construir(s));
  }
  // La celda no existe: se inserta en su fila, en el orden de columnas
  const reFila = new RegExp('(<row r="' + fila + '"[^>]*>)([\\s\\S]*?)(</row>)');
  const mf = xml.match(reFila);
  if (!mf) throw new Error('No existe la fila ' + fila + ' en la plantilla');
  const col = ref.replace(/\d+/, '');
  const celdas = mf[2].match(/<c r="[A-Z]+\d+"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || [];
  let insertado = false;
  const nuevas = [];
  for (const c of celdas) {
    const cc = c.match(/<c r="([A-Z]+)\d+"/)[1];
    if (!insertado && colNum(cc) > colNum(col)) { nuevas.push(construir()); insertado = true; }
    nuevas.push(c);
  }
  if (!insertado) nuevas.push(construir());
  return xml.replace(reFila, (_, a, __, c) => a + nuevas.join('') + c);
}

function generarXlsx(plantilla, { anio, mes, pedidos }) {
  const archivos = unzipSync(plantilla);
  let hoja = strFromU8(archivos['xl/worksheets/sheet1.xml']);
  const lineas = lineasDeVentas(pedidos);

  // Título del mes
  hoja = ponerCelda(hoja, 'C1', { v: 'CONTABILIDAD INIZITECH ' + MESES[mes - 1].toUpperCase() + ' ' + anio });

  // Bloques: Fecha / Producto / Ingreso por venta
  let k = 0;
  for (const b of BLOQUES) {
    let diaAnterior = null;
    for (let fila = b.desde; fila <= b.hasta && k < lineas.length; fila++, k++) {
      const l = lineas[k];
      if (l.dia !== diaAnterior) hoja = ponerCelda(hoja, b.cols[0] + fila, { v: textoDia(l.dia) });
      diaAnterior = l.dia;
      hoja = ponerCelda(hoja, b.cols[1] + fila, { v: l.cantidad + 'x ' + l.producto + (l.opciones ? ' (' + l.opciones + ')' : '') + (l.estado === 'pendiente' ? ' (PENDIENTE DE PAGO)' : '') });
      hoja = ponerCelda(hoja, b.cols[2] + fila, { v: l.totalLinea });
      if (l.costoLinea != null) {
        hoja = ponerCelda(hoja, b.costo + fila, { v: l.costoLinea });
        hoja = ponerCelda(hoja, b.util + fila, { f: b.cols[2] + fila + '-' + b.costo + fila + '-' + b.gastos + fila });
      }
    }
    for (const [col, filaTotal] of b.totales) hoja = ponerCelda(hoja, col + filaTotal, { f: 'SUM(' + col + b.desde + ':' + col + b.hasta + ')' });
  }
  const sobran = Math.max(0, lineas.length - CAPACIDAD);
  if (sobran > 0) hoja = ponerCelda(hoja, 'E1', { v: 'Hay ' + sobran + ' líneas más: míralas en la hoja Detalle' });
  archivos['xl/worksheets/sheet1.xml'] = strToU8(hoja);

  // Hoja Detalle: todo, sin límite de espacio
  let det = strFromU8(archivos['xl/worksheets/sheet2.xml']);
  const molde = {};
  for (const m of (det.match(/<row r="2"[\s\S]*?<\/row>/) || [''])[0].matchAll(/<c r="([A-Z]+)2"([^>]*?)>/g)) {
    molde[m[1]] = (m[2].match(/\ss="(\d+)"/) || [])[1];
  }
  const celdaTxt = (col, fila, v) => '<c r="' + col + fila + '"' + (molde[col] ? ' s="' + molde[col] + '"' : '') + ' t="inlineStr"><is><t xml:space="preserve">' + esc(v) + '</t></is></c>';
  const celdaNum = (col, fila, v) => '<c r="' + col + fila + '"' + (molde[col] ? ' s="' + molde[col] + '"' : '') + ' t="n"><v>' + v + '</v></c>';
  const fila1 = (det.match(/<row r="1"[\s\S]*?<\/row>/) || [''])[0];
  const sCab = (fila1.match(/<c r="L1" s="(\d+)"/) || [])[1];
  const cabNueva = ['M', 'N'].map((col, i) => '<c r="' + col + '1"' + (sCab ? ' s="' + sCab + '"' : '') + ' t="inlineStr"><is><t>' + ['Estado', 'Costo línea'][i] + '</t></is></c>').join('');
  molde.N = molde.L;
  const filas = [];
  let r = 2;
  for (const l of lineas) {
    const [a, m, d] = l.dia.split('-');
    filas.push('<row r="' + r + '">' +
      celdaTxt('A', r, d + '/' + m + '/' + a) + celdaTxt('B', r, l.pedido) + celdaTxt('C', r, l.producto) + celdaTxt('D', r, l.opciones) +
      celdaNum('E', r, l.cantidad) + celdaNum('F', r, l.precio) + celdaNum('G', r, l.totalLinea) +
      celdaTxt('H', r, NOMBRE_CANAL[l.canal] ?? l.canal) + celdaTxt('I', r, NOMBRE_PAGO[l.pago] ?? l.pago) +
      (l.primera ? celdaNum('J', r, l.envio) + celdaNum('K', r, l.descuento) + celdaNum('L', r, l.totalPedido) : '') +
      celdaTxt('M', r, ESTADOS[l.estado] ?? l.estado) + (l.costoLinea != null ? celdaNum('N', r, l.costoLinea) : '') + '</row>');
    r++;
  }
  const ultima = r - 1;
  const f = (col) => '<c r="' + col + r + '"' + (molde[col] ? ' s="' + molde[col] + '"' : '') + '><f>SUM(' + col + '2:' + col + ultima + ')</f></c>';
  filas.push('<row r="' + r + '">' + celdaTxt('A', r, 'TOTAL') + f('G') + f('J') + f('K') + f('L') + f('N') + '</row>');
  det = det.replace(/<sheetData>[\s\S]*<\/sheetData>/, () => '<sheetData>' + fila1.replace('</row>', cabNueva + '</row>') + filas.join('') + '</sheetData>');
  det = det.replace(/<dimension ref="[^"]*"\/>/, '<dimension ref="A1:N' + r + '"/>');
  det = det.replace('</cols>', '<col width="18" customWidth="1" min="13" max="13"/><col width="15" customWidth="1" min="14" max="14"/></cols>');
  archivos['xl/worksheets/sheet2.xml'] = strToU8(det);

  // Nombre de la hoja del mes
  let libro = strFromU8(archivos['xl/workbook.xml']);
  libro = libro.replace('name="Ventas"', 'name="Ventas ' + MES3[mes - 1] + ' ' + anio + '"');
  archivos['xl/workbook.xml'] = strToU8(libro);

  return { bytes: zipSync(archivos, { level: 6 }), lineas: lineas.length, sobran };
}

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// Envía un archivo a Telegram; devuelve true si salió bien
async function enviarArchivo(chatId, nombre, contenido, tipo, caption) {
  const fd = new FormData();
  fd.append('chat_id', String(chatId));
  fd.append('caption', caption);
  fd.append('document', new Blob([contenido], { type: tipo }), nombre);
  const r = await fetch('https://api.telegram.org/bot' + TOKEN() + '/sendDocument', { method: 'POST', body: fd }).then(x => x.json()).catch(() => ({ ok: false }));
  return r.ok === true;
}

async function enviarCsv(chatId, nombre, contenido, caption) {
  if (!(await enviarArchivo(chatId, nombre, contenido, 'text/csv', caption))) {
    await API('sendMessage', { chat_id: chatId, text: 'No pude enviar el archivo ' + nombre + '. Intenta de nuevo.' });
  }
}

async function enviarInformeVentas(chatId, texto) {
  const periodo = mesDelComando(texto);
  if (!periodo) return API('sendMessage', { chat_id: chatId, text: 'No entendí el mes. Ejemplos:\n/ventas\n/ventas noviembre\n/ventas 2026-11' });
  const { desde, hasta } = rangoMes(periodo);
  const { data: pedidos, error } = await db().from('pedidos')
    .select('numero,creado_en,canal,forma_pago,subtotal,descuento,costo_envio,total,estado,clientes(nombre),detalle_pedido(cantidad,nombre_producto,precio_unitario,costo_unitario,especificaciones,productos(costo))')
    .in('estado', ['pendiente', 'confirmado', 'entregado']).gte('creado_en', desde).lt('creado_en', hasta)
    .order('creado_en', { ascending: true }).limit(1000);
  if (error) return API('sendMessage', { chat_id: chatId, text: 'No pude armar el informe. Intenta de nuevo.' });
  await API('sendMessage', { chat_id: chatId, text: resumenVentas(pedidos, periodo) });
  if (pedidos.length > 0) {
    for (const m of ventasPorDia(pedidos, periodo)) await API('sendMessage', { chat_id: chatId, text: m });
    const sufijo = periodo.anio + '-' + dosDigitos(periodo.mes);
    let enviado = false;
    try {
      const { data: blob, error: ePlantilla } = await db().storage.from('contabilidad').download('plantilla-ventas.xlsx');
      if (ePlantilla || !blob) throw new Error('sin plantilla');
      const r = generarXlsx(new Uint8Array(await blob.arrayBuffer()), { anio: periodo.anio, mes: periodo.mes, pedidos });
      const nota = r.sobran > 0 ? '\n⚠️ La hoja del mes tiene espacio para ' + CAPACIDAD + ' líneas. Las otras ' + r.sobran + ' están en la hoja Detalle.' : '';
      enviado = await enviarArchivo(chatId, 'ventas-' + sufijo + '.xlsx', r.bytes, XLSX,
        '📎 Tu hoja del mes con tu formato. Los costos salen si ya los cargaste en la base. Los gastos van en blanco, para que los escribas tú. Los pedidos sin pagar traen la marca (PENDIENTE DE PAGO). Para pasarla a tu Excel: clic derecho en la pestaña → Mover o copiar → elige tu libro.' + nota);
    } catch (e) { console.error('excel del mes:', e?.message); }
    if (!enviado) {
      await API('sendMessage', { chat_id: chatId, text: 'No pude armar el Excel con tu formato. Te mando los archivos CSV.' });
      await enviarCsv(chatId, 'ventas-' + sufijo + '-por-producto.csv', aCsvProductos(pedidos), '📎 Una fila por producto vendido (ábrelo con Excel)');
      await enviarCsv(chatId, 'ventas-' + sufijo + '-por-pedido.csv', aCsv(pedidos), '📎 Una fila por pedido, con envío, descuento y total');
    }
  }
}

const AYUDA = 'Comandos:\n/ventas → ventas del mes por día y por producto (también /ventas noviembre)\n/garantias → ver garantías abiertas\n/garantia INZ-1234 → registrar una garantía de un pedido';

Deno.serve(async (req) => {
  const url = new URL(req.url);
  // Enlace de configuración: se abre una vez y registra el bot en Telegram con la clave nueva
  if (req.method === 'GET' && url.searchParams.get('configurar') === '1') {
    if (!SECRETO) return new Response('falta el secreto TELEGRAM_WEBHOOK_SECRET', { status: 500 });
    const r = await API('setWebhook', { url: WEBHOOK_URL, secret_token: SECRETO, allowed_updates: ['message', 'callback_query'] });
    return new Response(JSON.stringify({ configurado: r.ok === true, respuesta: r }, null, 2), { headers: { 'Content-Type': 'application/json' } });
  }
  if (!SECRETO || req.headers.get('x-telegram-bot-api-secret-token') !== SECRETO) return new Response('no autorizado', { status: 401 });
  if (!TOKEN()) return new Response('falta TELEGRAM_BOT_TOKEN', { status: 500 });

  const u = await req.json().catch(() => ({}));

  const cq = u?.callback_query;
  if (cq) {
    const chatId = cq.message?.chat?.id;
    let texto = 'Botón no reconocido.';
    if (!chatId || !(await esRegistrado(chatId))) texto = 'No autorizado.';
    else {
      const [accion, valor] = String(cq.data || '').split(':');
      if (valor && (accion === 'pagado' || accion === 'confirmar')) texto = await marcarPagado(cq, valor);
      else if (valor && accion === 'entregado') texto = await marcarEntregado(cq, valor);
      else if (valor && accion === 'garantia') texto = await pedirFalla(chatId, valor);
      else if (valor && accion === 'resuelta') texto = await marcarResuelta(cq, valor);
    }
    await API('answerCallbackQuery', { callback_query_id: cq.id, text: texto });
    return new Response('ok');
  }

  const msg = u?.message;
  const chatId = msg?.chat?.id;
  if (!chatId) return new Response('ok');
  if (!(await esRegistrado(chatId))) {
    await API('sendMessage', { chat_id: chatId, text: 'Hola, gracias por escribir.' });
    return new Response('ok');
  }

  const texto = String(msg.text || '').trim();
  const pregunta = String(msg.reply_to_message?.text || '');
  const enRespuesta = pregunta.match(/Garantía (INZ-\d+)/);

  if (enRespuesta && pregunta.includes('falla tiene') && texto) {
    await registrarGarantia(chatId, enRespuesta[1], texto);
  } else if (/^\/ventas\b/i.test(texto)) {
    await enviarInformeVentas(chatId, texto);
  } else if (/^\/garantias\b/i.test(texto)) {
    await listarGarantias(chatId);
  } else if (/^\/garantia\b/i.test(texto)) {
    const m = texto.toUpperCase().match(/INZ-\d+/);
    if (m) await pedirFalla(chatId, m[0]);
    else await API('sendMessage', { chat_id: chatId, text: 'Escribe el número del pedido, por ejemplo: /garantia INZ-1015' });
  } else {
    await API('sendMessage', { chat_id: chatId, text: AYUDA });
  }
  return new Response('ok');
});
