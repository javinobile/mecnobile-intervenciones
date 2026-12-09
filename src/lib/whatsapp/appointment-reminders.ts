import prisma from '../../../lib/prisma';
import { areAppointmentRemindersEnabled, isWhatsAppConfigured } from './config';
import { notifyAppointmentReminder } from './meta-client';
import { normalizeWaId } from './phone';

const HOUR_MS = 60 * 60 * 1000;

/** El recordatorio sale cuando faltan 24 h o menos para el turno… */
const REMIND_BEFORE_MS = 24 * HOUR_MS;
/** …pero no si faltan menos de 2 h (p.ej. el servidor estuvo caído): ya no sirve. */
const MIN_LEAD_MS = 2 * HOUR_MS;
/** Cada cuánto se revisan los turnos. */
const TICK_MS = 10 * 60 * 1000;
/** Primera pasada un rato después de arrancar, para no competir con el arranque. */
const FIRST_TICK_DELAY_MS = 60 * 1000;

/**
 * Envía el recordatorio (uno solo) de los turnos CONFIRMADO que empiezan en las próximas 24 h.
 *
 * - Solo turnos pedidos con 24 h o más de anticipación: si se sacó para mañana,
 *   la confirmación es reciente y el recordatorio sobra.
 * - Se excluyen los que ya tienen OT abierta (el auto ya está en el taller).
 * - `reminderSentAt` se marca de forma atómica antes de enviar, así dos pasadas
 *   simultáneas nunca mandan dos mensajes. Si Meta rechaza el envío se desmarca
 *   y se reintenta en la próxima pasada (mientras falten más de 2 h).
 */
export async function sendDueAppointmentReminders(now: Date = new Date()): Promise<void> {
    if (!isWhatsAppConfigured()) return;

    const candidates = await prisma.appointment.findMany({
        where: {
            status: 'CONFIRMADO',
            reminderSentAt: null,
            interventionId: null,
            startsAt: {
                gt: new Date(now.getTime() + MIN_LEAD_MS),
                lte: new Date(now.getTime() + REMIND_BEFORE_MS),
            },
        },
        select: {
            id: true,
            startsAt: true,
            createdAt: true,
            clientName: true,
            clientPhone: true,
            whatsappWaId: true,
        },
    });

    for (const ap of candidates) {
        if (ap.startsAt.getTime() - ap.createdAt.getTime() < REMIND_BEFORE_MS) continue;

        const toWaId = ap.whatsappWaId || normalizeWaId(ap.clientPhone);
        if (!toWaId) continue;

        const claimedAt = new Date();
        const claim = await prisma.appointment.updateMany({
            where: { id: ap.id, reminderSentAt: null, status: 'CONFIRMADO', startsAt: ap.startsAt },
            data: { reminderSentAt: claimedAt },
        });
        if (claim.count !== 1) continue;

        const result = await notifyAppointmentReminder({
            toWaId,
            appointmentId: ap.id,
            clientName: ap.clientName,
            startsAt: ap.startsAt,
        }).catch((error) => {
            console.error('[recordatorio] Error inesperado:', error);
            return { ok: false as const, error: 'error inesperado' };
        });

        if (result.ok) {
            console.info(`[recordatorio] Enviado turno ${ap.id} (${ap.startsAt.toISOString()}).`);
        } else {
            console.error(`[recordatorio] No se pudo enviar turno ${ap.id}: ${result.error}`);
            await prisma.appointment.updateMany({
                where: { id: ap.id, reminderSentAt: claimedAt },
                data: { reminderSentAt: null },
            });
        }
    }
}

const globalForReminders = globalThis as unknown as {
    appointmentRemindersTimer?: ReturnType<typeof setInterval>;
};

/** Arranca la revisión periódica (una sola vez por proceso). La llama `instrumentation.ts`. */
export function startAppointmentReminderScheduler(): void {
    if (!areAppointmentRemindersEnabled() || globalForReminders.appointmentRemindersTimer) return;

    let running = false;
    const tick = async () => {
        if (running) return;
        running = true;
        try {
            await sendDueAppointmentReminders();
        } catch (error) {
            console.error('[recordatorio] Falló la revisión de turnos:', error);
        } finally {
            running = false;
        }
    };

    setTimeout(() => void tick(), FIRST_TICK_DELAY_MS);
    globalForReminders.appointmentRemindersTimer = setInterval(() => void tick(), TICK_MS);
    console.info('[recordatorio] Recordatorios de turnos activos (cada 10 min).');
}
