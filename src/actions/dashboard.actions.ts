'use server';

import prisma from '../../lib/prisma';
import { requireStaff } from '@/lib/auth-guards';

const HOUR_MS = 60 * 60 * 1000;
/** Cancelaciones del cliente que se muestran como aviso (las más viejas ya se vieron). */
const CLIENT_CANCEL_WINDOW_MS = 48 * HOUR_MS;

export type DashboardAppointment = {
    id: string;
    startsAt: Date;
    clientName: string;
    licensePlate: string | null;
    notes: string | null;
    status: 'PENDIENTE' | 'PROPUESTA_ENVIADA' | 'CONFIRMADO' | 'CANCELADO';
    canceledBy: string | null;
    canceledAt: Date | null;
    attendanceConfirmedAt: Date | null;
    interventionId: string | null;
    interventionOtNumber: number | null;
};

export type DashboardOt = {
    id: string;
    otNumber: number;
    description: string;
    dateOfIntervention: Date;
    estimatedReadyAt: Date | null;
    cost: number;
    car: { licensePlate: string };
    performedBy: { name: string | null };
};

export type DashboardOverview = {
    isAdmin: boolean;
    /** Agenda de hoy (incluye cancelados, atenuados en la vista). */
    todayAppointments: DashboardAppointment[];
    tomorrowCount: number;
    pendingCount: number;
    pendingAppointments: DashboardAppointment[];
    proposalsWaiting: DashboardAppointment[];
    clientCancellations: DashboardAppointment[];
    openOtCount: number;
    openOts: DashboardOt[];
    deliveriesToday: DashboardOt[];
    overdueDeliveries: DashboardOt[];
    cancelRequestCount: number;
    historyPendingCount: number;
    quotesSentCount: number;
    totals: { cars: number; clients: number } | null;
};

const appointmentSelect = {
    id: true,
    startsAt: true,
    clientName: true,
    licensePlate: true,
    notes: true,
    status: true,
    canceledBy: true,
    canceledAt: true,
    attendanceConfirmedAt: true,
    interventionId: true,
    intervention: { select: { otNumber: true } },
} as const;

const otSelect = {
    id: true,
    otNumber: true,
    description: true,
    dateOfIntervention: true,
    estimatedReadyAt: true,
    cost: true,
    car: { select: { licensePlate: true } },
    performedBy: { select: { name: true } },
} as const;

type AppointmentRow = {
    id: string;
    startsAt: Date;
    clientName: string;
    licensePlate: string | null;
    notes: string | null;
    status: DashboardAppointment['status'];
    canceledBy: string | null;
    canceledAt: Date | null;
    attendanceConfirmedAt: Date | null;
    interventionId: string | null;
    intervention: { otNumber: number } | null;
};

function toAppointment(r: AppointmentRow): DashboardAppointment {
    const { intervention, ...rest } = r;
    return { ...rest, interventionOtNumber: intervention?.otNumber ?? null };
}

type OtRow = Omit<DashboardOt, 'cost'> & { cost: { toNumber(): number } };

function toOt(r: OtRow): DashboardOt {
    // `cost` es Decimal: no cruza a Client Components.
    return { ...r, cost: r.cost.toNumber() };
}

/**
 * Resumen operativo del taller para el panel principal: qué hay hoy, qué falta
 * confirmar y qué requiere atención. Los turnos son de todo el taller; las OT del
 * mecánico se limitan a las suyas (igual que antes en el dashboard).
 */
export async function getDashboardOverview(): Promise<DashboardOverview | null> {
    const session = await requireStaff();
    if (!session) return null;

    const isAdmin = session.user.role === 'ADMIN';
    const own = isAdmin ? {} : { performedById: session.user.id };

    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const dayAfterStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);

    const [
        todayRows,
        tomorrowCount,
        pendingCount,
        pendingRows,
        proposalRows,
        cancelRows,
        openOtCount,
        openOtRows,
        deliveryRows,
        overdueRows,
        cancelRequestCount,
        historyPendingCount,
        quotesSentCount,
        carsCount,
        clientsCount,
    ] = await Promise.all([
        prisma.appointment.findMany({
            where: { startsAt: { gte: todayStart, lt: tomorrowStart } },
            orderBy: { startsAt: 'asc' },
            select: appointmentSelect,
        }),
        prisma.appointment.count({
            where: {
                startsAt: { gte: tomorrowStart, lt: dayAfterStart },
                status: { not: 'CANCELADO' },
            },
        }),
        prisma.appointment.count({ where: { status: 'PENDIENTE' } }),
        prisma.appointment.findMany({
            where: { status: 'PENDIENTE' },
            orderBy: { startsAt: 'asc' },
            take: 5,
            select: appointmentSelect,
        }),
        prisma.appointment.findMany({
            where: { status: 'PROPUESTA_ENVIADA' },
            orderBy: { startsAt: 'asc' },
            take: 5,
            select: appointmentSelect,
        }),
        prisma.appointment.findMany({
            where: {
                status: 'CANCELADO',
                canceledBy: 'CLIENTE_WHATSAPP',
                canceledAt: { gte: new Date(now.getTime() - CLIENT_CANCEL_WINDOW_MS) },
            },
            orderBy: { canceledAt: 'desc' },
            take: 5,
            select: appointmentSelect,
        }),
        prisma.intervention.count({ where: { status: 'ABIERTA', ...own } }),
        prisma.intervention.findMany({
            where: { status: 'ABIERTA', ...own },
            orderBy: { dateOfIntervention: 'desc' },
            take: 6,
            select: otSelect,
        }),
        prisma.intervention.findMany({
            where: {
                status: 'ABIERTA',
                cancelRequestedAt: null,
                estimatedReadyAt: { gte: todayStart, lt: tomorrowStart },
                ...own,
            },
            orderBy: { estimatedReadyAt: 'asc' },
            take: 8,
            select: otSelect,
        }),
        prisma.intervention.findMany({
            where: {
                status: 'ABIERTA',
                cancelRequestedAt: null,
                estimatedReadyAt: { lt: todayStart },
                ...own,
            },
            orderBy: { estimatedReadyAt: 'asc' },
            take: 5,
            select: otSelect,
        }),
        prisma.intervention.count({
            where: { status: 'ABIERTA', cancelRequestedAt: { not: null }, ...own },
        }),
        isAdmin ? prisma.carHistoryRequest.count({ where: { status: 'PENDIENTE' } }) : Promise.resolve(0),
        // Solo los vigentes: vencen al terminar el día de validez y pasan al histórico.
        prisma.quote.count({ where: { status: 'ENVIADO', validUntil: { gte: todayStart } } }),
        isAdmin ? prisma.car.count() : Promise.resolve(0),
        isAdmin ? prisma.client.count() : Promise.resolve(0),
    ]);

    return {
        isAdmin,
        todayAppointments: todayRows.map(toAppointment),
        tomorrowCount,
        pendingCount,
        pendingAppointments: pendingRows.map(toAppointment),
        proposalsWaiting: proposalRows.map(toAppointment),
        clientCancellations: cancelRows.map(toAppointment),
        openOtCount,
        openOts: openOtRows.map(toOt),
        deliveriesToday: deliveryRows.map(toOt),
        overdueDeliveries: overdueRows.map(toOt),
        cancelRequestCount,
        historyPendingCount,
        quotesSentCount,
        totals: isAdmin ? { cars: carsCount, clients: clientsCount } : null,
    };
}
