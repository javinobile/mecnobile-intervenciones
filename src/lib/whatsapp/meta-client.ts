import { createHmac, timingSafeEqual } from 'crypto';
import { getWhatsAppConfig, isWhatsAppConfigured } from './config';
import prisma from '../../../lib/prisma';
import {
    formatDateTimeEsAr,
    formatMetaRecipientWaId,
    formatSlotButtonLabel,
    normalizeWaId,
} from './phone';

/** Prefijo de los IDs de botón con las alternativas de turno (`turno_slot_0`…). */
export const SLOT_BUTTON_PREFIX = 'turno_slot_';

export type SendResult = { ok: true } | { ok: false; error: string };

/**
 * Margen de la ventana de servicio. Meta da 24 h desde el último mensaje del cliente;
 * usamos 23 h para no quedar al borde (el mensaje podría llegar con la ventana ya cerrada).
 */
const SERVICE_WINDOW_MS = 23 * 60 * 60 * 1000;

/** Variantes 54… / 549… del mismo celular argentino para buscar la conversación. */
function waIdVariants(waId: string): string[] {
    const normalized = normalizeWaId(waId) || waId.replace(/\D/g, '');
    const variants = new Set<string>([waId, normalized, formatMetaRecipientWaId(normalized)]);
    if (/^54\d{10}$/.test(normalized)) variants.add(`549${normalized.slice(2)}`);
    return Array.from(variants).filter(Boolean);
}

/**
 * ¿Está abierta la ventana de 24 h para mandar texto libre / interactivos?
 *
 * Fuera de la ventana Meta igual responde HTTP 200 al envío y recién después informa
 * el fallo por webhook (status `failed`, error 131047), así que no alcanza con mirar
 * la respuesta: hay que decidir antes, según el último mensaje recibido del cliente.
 */
export async function isWithinServiceWindow(waId: string): Promise<boolean> {
    try {
        const conv = await prisma.whatsAppConversation.findFirst({
            where: { waId: { in: waIdVariants(waId) }, lastInboundAt: { not: null } },
            orderBy: { lastInboundAt: 'desc' },
            select: { lastInboundAt: true },
        });
        return Boolean(
            conv?.lastInboundAt && Date.now() - conv.lastInboundAt.getTime() < SERVICE_WINDOW_MS
        );
    } catch (error) {
        // Ante la duda, plantilla: se entrega siempre (dentro o fuera de la ventana).
        console.error('No se pudo verificar la ventana de 24 h de WhatsApp:', error);
        return false;
    }
}

/** Registra un mensaje entrante del cliente (abre/renueva la ventana de 24 h). */
export async function recordInboundMessage(waId: string): Promise<void> {
    await prisma.whatsAppConversation.upsert({
        where: { waId },
        create: { waId, step: 'IDLE', lastInboundAt: new Date() },
        update: { lastInboundAt: new Date() },
    });
}

async function graphPost(path: string, body: Record<string, unknown>): Promise<SendResult> {
    if (!isWhatsAppConfigured()) {
        return { ok: false, error: 'WhatsApp no configurado (faltan variables de entorno).' };
    }

    const { accessToken, apiVersion } = getWhatsAppConfig();
    const url = `https://graph.facebook.com/${apiVersion}/${path}`;

    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const msg =
                (data as { error?: { message?: string } })?.error?.message ||
                `HTTP ${res.status}`;
            console.error('WhatsApp API error:', data);
            return { ok: false, error: msg };
        }
        return { ok: true };
    } catch (error) {
        console.error('WhatsApp fetch error:', error);
        return { ok: false, error: 'Error de red al llamar a Meta.' };
    }
}

export async function sendTextMessage(toWaId: string, body: string): Promise<SendResult> {
    const { phoneNumberId } = getWhatsAppConfig();
    return graphPost(`${phoneNumberId}/messages`, {
        messaging_product: 'whatsapp',
        to: formatMetaRecipientWaId(toWaId),
        type: 'text',
        text: { preview_url: false, body },
    });
}

/**
 * Botones de respuesta rápida (máximo 3, título de hasta 20 caracteres).
 * Solo válidos dentro de la ventana de 24 h desde el último mensaje del cliente.
 */
export async function sendInteractiveButtons(
    toWaId: string,
    bodyText: string,
    buttons: Array<{ id: string; title: string }>
): Promise<SendResult> {
    const { phoneNumberId } = getWhatsAppConfig();
    return graphPost(`${phoneNumberId}/messages`, {
        messaging_product: 'whatsapp',
        to: formatMetaRecipientWaId(toWaId),
        type: 'interactive',
        interactive: {
            type: 'button',
            body: { text: bodyText },
            action: {
                buttons: buttons.slice(0, 3).map((button) => ({
                    type: 'reply',
                    reply: { id: button.id, title: button.title.slice(0, 20) },
                })),
            },
        },
    });
}

/** Lista interactiva (hasta 10 filas). Título de fila ≤ 24 caracteres, descripción ≤ 72. */
export async function sendInteractiveList(
    toWaId: string,
    bodyText: string,
    rows: Array<{ id: string; title: string; description?: string }>,
    opts: { buttonLabel?: string; sectionTitle?: string } = {}
): Promise<SendResult> {
    const { phoneNumberId } = getWhatsAppConfig();
    return graphPost(`${phoneNumberId}/messages`, {
        messaging_product: 'whatsapp',
        to: formatMetaRecipientWaId(toWaId),
        type: 'interactive',
        interactive: {
            type: 'list',
            body: { text: bodyText.slice(0, 1024) },
            action: {
                button: (opts.buttonLabel || 'Ver opciones').slice(0, 20),
                sections: [
                    {
                        title: (opts.sectionTitle || 'Opciones').slice(0, 24),
                        rows: rows.slice(0, 10).map((row) => ({
                            id: row.id,
                            title: row.title.slice(0, 24),
                            ...(row.description
                                ? { description: row.description.slice(0, 72) }
                                : {}),
                        })),
                    },
                ],
            },
        },
    });
}

export type ChoiceOption = { id: string; title: string; description?: string };

/**
 * Ofrece una elección cerrada: botones si son hasta 3 con título corto, lista si son más.
 * Si Meta rechaza el mensaje interactivo, cae a texto numerado (o `fallbackText`)
 * para que el cliente igual pueda responder escribiendo.
 */
export async function sendChoice(
    toWaId: string,
    bodyText: string,
    options: ChoiceOption[],
    opts: { listButtonLabel?: string; fallbackText?: string } = {}
): Promise<SendResult> {
    const useButtons = options.length <= 3 && options.every((o) => o.title.length <= 20);
    const result = useButtons
        ? await sendInteractiveButtons(
              toWaId,
              bodyText,
              options.map((o) => ({ id: o.id, title: o.title }))
          )
        : await sendInteractiveList(toWaId, bodyText, options, {
              buttonLabel: opts.listButtonLabel,
          });
    if (result.ok) return result;

    const lines = options.map((o, i) => `${i + 1}) ${o.title}${o.description ? ` — ${o.description}` : ''}`);
    return sendTextMessage(
        toWaId,
        opts.fallbackText ?? `${bodyText}\n\n${lines.join('\n')}\n\nRespondé con el número de la opción.`
    );
}

/**
 * Meta rechaza (error 132018) parámetros de plantilla con saltos de línea, tabs
 * o más de 4 espacios seguidos.
 */
function sanitizeTemplateParam(text: string): string {
    const clean = text.replace(/[\r\n\t]+/g, ' · ').replace(/ {2,}/g, ' ').trim();
    return clean || '-';
}

/**
 * Envía una plantilla aprobada. Si `buttonPayloads` está presente, adjunta
 * componentes Quick Reply (títulos fijos en Meta; el payload vuelve en el webhook).
 */
export async function sendTemplateMessage(
    toWaId: string,
    templateName: string,
    languageCode: string,
    bodyParams: string[],
    buttonPayloads?: string[]
): Promise<SendResult> {
    const { phoneNumberId } = getWhatsAppConfig();
    const components: Array<Record<string, unknown>> = [];

    if (bodyParams.length) {
        components.push({
            type: 'body',
            parameters: bodyParams.map((text) => ({ type: 'text', text: sanitizeTemplateParam(text) })),
        });
    }

    if (buttonPayloads?.length) {
        for (let i = 0; i < buttonPayloads.length; i++) {
            components.push({
                type: 'button',
                sub_type: 'quick_reply',
                index: String(i),
                parameters: [{ type: 'payload', payload: buttonPayloads[i] }],
            });
        }
    }

    const send = (code: string) =>
        graphPost(`${phoneNumberId}/messages`, {
            messaging_product: 'whatsapp',
            to: formatMetaRecipientWaId(toWaId),
            type: 'template',
            template: { name: templateName, language: { code }, components },
        });

    // Cada plantilla queda aprobada en un idioma (hoy las de turnos en `en`, las de historial
    // en `es_AR`). Si no existe en el configurado (#132001), se prueba con los otros.
    let result = await send(languageCode);
    for (const code of TEMPLATE_LANGUAGE_FALLBACKS) {
        if (result.ok || !result.error.includes('132001') || code === languageCode) continue;
        result = await send(code);
    }
    return result;
}

const TEMPLATE_LANGUAGE_FALLBACKS = ['es_AR', 'es', 'en'];

/**
 * Plantilla `turno_alternativas`: {{1}} nombre · {{2}} {{3}} {{4}} un horario por opción
 * (fecha completa) + 3 Quick Reply con payload `turno_slot_N`. Con 2 horarios la tercera
 * opción dice "Sin tercera opción" (si la tocan, el bot responde que no está disponible).
 */
export async function sendAlternativesTemplate(
    toWaId: string,
    clientName: string,
    slots: Date[]
): Promise<SendResult> {
    const { templateAlternativas, templateLanguage } = getWhatsAppConfig();
    const options = [0, 1, 2].map((i) =>
        slots[i] ? formatDateTimeEsAr(slots[i]).full : 'Sin tercera opción'
    );
    return sendTemplateMessage(
        toWaId,
        templateAlternativas,
        templateLanguage,
        [clientName, ...options],
        [0, 1, 2].map((i) => `${SLOT_BUTTON_PREFIX}${i}`)
    );
}

/**
 * Confirma el turno al cliente.
 * - Ventana de 24 h abierta: texto libre generado por el sistema.
 * - Ventana cerrada (o si el texto falla): plantilla Utility `turno_confirmado`:
 *   {{1}} nombre · {{2}} fecha · {{3}} hora
 */
export async function notifyAppointmentConfirmed(opts: {
    toWaId: string;
    clientName: string;
    startsAt: Date;
}): Promise<SendResult> {
    const { templateConfirmado, templateLanguage } = getWhatsAppConfig();
    const { fecha, hora, full } = formatDateTimeEsAr(opts.startsAt);

    const text =
        `Hola ${opts.clientName}, tu turno en Nóbile quedó *confirmado*.\n` +
        `Fecha: ${fecha}\n` +
        `Hora: ${hora}\n` +
        `(${full})\n` +
        `Te esperamos en el taller. Si no podés asistir, avisanos por este medio.`;

    if (await isWithinServiceWindow(opts.toWaId)) {
        const textResult = await sendTextMessage(opts.toWaId, text);
        if (textResult.ok) return textResult;
    }

    return sendTemplateMessage(opts.toWaId, templateConfirmado, templateLanguage, [
        opts.clientName,
        fecha,
        hora,
    ]);
}

/** Prefijo de los botones del recordatorio: `remind:ok|move|cancel:<appointmentId>`. */
export const REMINDER_BUTTON_PREFIX = 'remind:';

export type ReminderAction = 'ok' | 'move' | 'cancel';

/** Botones del recordatorio, en el mismo orden que los Quick Reply de la plantilla. */
const REMINDER_BUTTONS: Array<{ action: ReminderAction; title: string }> = [
    { action: 'ok', title: 'Confirmo asistencia' },
    { action: 'move', title: 'Cambiar horario' },
    { action: 'cancel', title: 'Cancelar turno' },
];

export function parseReminderButton(
    buttonId: string
): { action: ReminderAction; appointmentId: string } | null {
    const match = buttonId.match(/^remind:(ok|move|cancel):(.+)$/);
    return match ? { action: match[1] as ReminderAction, appointmentId: match[2] } : null;
}

/**
 * Recordatorio del turno (~24 h antes), con botones *Confirmo asistencia* /
 * *Cambiar horario* / *Cancelar turno* (payload `remind:<acción>:<id>`).
 * Casi siempre sale fuera de la ventana de 24 h, así que normalmente va por la
 * plantilla Utility `turno_recordatorio` ({{1}} nombre · {{2}} fecha · {{3}} hora,
 * 3 Quick Reply fijos). Si el cliente escribió hace poco, botones interactivos.
 */
export async function notifyAppointmentReminder(opts: {
    toWaId: string;
    appointmentId: string;
    clientName: string;
    startsAt: Date;
}): Promise<SendResult> {
    const { templateRecordatorio, templateLanguage } = getWhatsAppConfig();
    const { fecha, hora } = formatDateTimeEsAr(opts.startsAt);
    const ids = REMINDER_BUTTONS.map((b) => `${REMINDER_BUTTON_PREFIX}${b.action}:${opts.appointmentId}`);

    if (await isWithinServiceWindow(opts.toWaId)) {
        const result = await sendInteractiveButtons(
            opts.toWaId,
            `Hola ${opts.clientName}, te recordamos tu turno en Nóbile.\n` +
                `Fecha: *${fecha}*\n` +
                `Hora: *${hora}*\n` +
                `Si no podés asistir, respondé cancelar o avisanos por este medio.`,
            REMINDER_BUTTONS.map((b, i) => ({ id: ids[i], title: b.title }))
        );
        if (result.ok) return result;
    }

    return sendTemplateMessage(
        opts.toWaId,
        templateRecordatorio,
        templateLanguage,
        [opts.clientName, fecha, hora],
        ids
    );
}

/**
 * Aviso de historial autorizado/rechazado. Texto libre dentro de la ventana de 24 h;
 * si Meta lo rechaza, plantilla Utility de respaldo
 * (`historial_aprobado`: {{1}} dominio · {{2}} email; `historial_rechazado`: {{1}} dominio · {{2}} motivo).
 */
export async function notifyHistoryDecision(opts: {
    toWaId: string;
    plate: string;
    approved: boolean;
    email?: string;
    reason?: string | null;
}): Promise<SendResult> {
    const { templateHistorialAprobado, templateHistorialRechazado, templateLanguage } =
        getWhatsAppConfig();

    const text = opts.approved
        ? `Tu historial del dominio *${opts.plate}* fue autorizado y enviado a *${opts.email}*.\n` +
          `Revisá tu casilla (y spam).`
        : `Tu solicitud de historial del dominio *${opts.plate}* no pudo ser autorizada` +
          (opts.reason ? ` (${opts.reason})` : '') +
          `.\nSi necesitás ayuda, escribinos.`;

    if (await isWithinServiceWindow(opts.toWaId)) {
        const textResult = await sendTextMessage(opts.toWaId, text);
        if (textResult.ok) return textResult;
    }

    return opts.approved
        ? sendTemplateMessage(opts.toWaId, templateHistorialAprobado, templateLanguage, [
              opts.plate,
              opts.email || '',
          ])
        : sendTemplateMessage(opts.toWaId, templateHistorialRechazado, templateLanguage, [
              opts.plate,
              opts.reason || 'sin motivo especificado',
          ]);
}

/**
 * Envía las alternativas del taller. Con la ventana de 24 h abierta, botones interactivos
 * con el horario en el título. Con la ventana cerrada (o si fallan), la plantilla
 * `turno_alternativas` con botones fijos Opcion 1/2/3 y payload `turno_slot_N`.
 * Último recurso (solo dentro de la ventana): texto numerado.
 */
export async function notifyAppointmentAlternatives(opts: {
    toWaId: string;
    clientName: string;
    slots: Date[];
}): Promise<SendResult> {
    const lines = opts.slots.map((slot, i) => {
        const { full } = formatDateTimeEsAr(slot);
        return `${i + 1}) ${full}`;
    });
    const optionsBlock = lines.join('\n');

    const windowOpen = await isWithinServiceWindow(opts.toWaId);

    const buttonsResult = windowOpen
        ? await sendInteractiveButtons(
        opts.toWaId,
        `Hola ${opts.clientName}, no podemos recibir tu auto en el horario que pediste.\n\n` +
            `Estos son los horarios disponibles:\n${optionsBlock}\n\n` +
            `Tocá el botón del horario que te convenga y tu turno queda confirmado.`,
        opts.slots.map((slot, i) => ({
            id: `${SLOT_BUTTON_PREFIX}${i}`,
            title: formatSlotButtonLabel(slot),
        }))
    )
        : null;
    if (buttonsResult?.ok) return buttonsResult;

    const templateResult = await sendAlternativesTemplate(opts.toWaId, opts.clientName, opts.slots);
    if (templateResult.ok) return templateResult;

    // Fuera de la ventana el texto libre no se entregaría (Meta responde 200 pero lo descarta).
    if (!windowOpen) return templateResult;

    return sendTextMessage(
        opts.toWaId,
        `Hola ${opts.clientName}, no podemos recibir tu auto en el horario pedido.\n` +
            `Estas son las opciones disponibles. Respondé con el *número* de la opción:\n\n` +
            `${optionsBlock}\n\n` +
            `Ejemplo: respondé *1* para la primera opción.`
    );
}

export function verifyMetaSignature(rawBody: string, signatureHeader: string | null): boolean {
    const { appSecret } = getWhatsAppConfig();
    if (!appSecret || appSecret.includes('your_')) {
        // En desarrollo sin secret: aceptar (log). En prod siempre configurar.
        console.warn('META_APP_SECRET no configurado: se omite validación de firma.');
        return true;
    }
    if (!signatureHeader?.startsWith('sha256=')) return false;

    const expected = createHmac('sha256', appSecret).update(rawBody).digest('hex');
    const received = signatureHeader.slice('sha256='.length);

    try {
        const a = Buffer.from(expected, 'utf8');
        const b = Buffer.from(received, 'utf8');
        if (a.length !== b.length) return false;
        return timingSafeEqual(a, b);
    } catch {
        return false;
    }
}
