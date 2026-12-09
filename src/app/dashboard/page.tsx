// app/dashboard/page.tsx
import Link from 'next/link';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import {
    AlertTriangle,
    CalendarClock,
    CalendarDays,
    CheckCircle2,
    ChevronRight,
    ClipboardList,
    FileText,
    Hourglass,
    PackageCheck,
    Wrench,
    XCircle,
} from 'lucide-react';
import { authOptions } from '@/auth';
import {
    getDashboardOverview,
    type DashboardAppointment,
    type DashboardOt,
} from '@/actions/dashboard.actions';
import RecentInterventionsList from '@/components/dashboard/RecentInterventionsList';

// ===============================================
// Formato (hora local del taller: TZ del contenedor)
// ===============================================

const pad2 = (n: number) => String(n).padStart(2, '0');

function isoDay(d: Date) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function hhmm(d: Date) {
    return d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

/** "hoy 14:00", "mañana 09:00", "mié 16/12 13:00" */
function when(d: Date, now: Date) {
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const diffDays = Math.round((day - today) / 86_400_000);
    if (diffDays === 0) return `hoy ${hhmm(d)}`;
    if (diffDays === 1) return `mañana ${hhmm(d)}`;
    if (diffDays === -1) return `ayer ${hhmm(d)}`;
    const weekday = d.toLocaleDateString('es-AR', { weekday: 'short' }).replace(/\./g, '');
    return `${weekday} ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${hhmm(d)}`;
}

function turnosHref(d?: Date) {
    return d ? `/dashboard/turnos?fecha=${isoDay(d)}` : '/dashboard/turnos';
}

function newOtHref(ap: DashboardAppointment) {
    const params = new URLSearchParams({ appointmentId: ap.id });
    if (ap.licensePlate) params.set('plate', ap.licensePlate);
    if (ap.notes) params.set('desc', ap.notes);
    return `/dashboard/interventions/new?${params.toString()}`;
}

const STATUS_CHIP: Record<DashboardAppointment['status'], { label: string; cls: string }> = {
    PENDIENTE: { label: 'Por confirmar', cls: 'bg-amber-100 text-amber-900' },
    PROPUESTA_ENVIADA: { label: 'Esperando cliente', cls: 'bg-sky-100 text-sky-900' },
    CONFIRMADO: { label: 'Confirmado', cls: 'bg-emerald-100 text-emerald-800' },
    CANCELADO: { label: 'Cancelado', cls: 'bg-red-100 text-red-800' },
};

// ===============================================
// Página
// ===============================================

export default async function DashboardPage() {
    const session = await getServerSession(authOptions);
    if (!session) redirect('/login');

    const role = session.user.role;
    if (role !== 'ADMIN' && role !== 'MECHANIC') {
        return (
            <div className="text-red-600 p-4 bg-red-50 border border-red-200 rounded-md text-sm">
                Acceso denegado. Tu rol ({role}) no tiene permisos para este panel.
            </div>
        );
    }

    const data = await getDashboardOverview().catch((error) => {
        console.error('Error fetching dashboard data:', error);
        return null;
    });

    const now = new Date();
    const todayLabel = now.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
    const firstName = session.user.name?.split(' ')[0] ?? '';

    if (!data) {
        return (
            <>
                <Header firstName={firstName} todayLabel={todayLabel} />
                <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md p-3">
                    No se pudo cargar el resumen. Probá recargar la página.
                </p>
            </>
        );
    }

    const activeToday = data.todayAppointments.filter((a) => a.status !== 'CANCELADO');
    const nextPending = data.pendingAppointments[0];

    return (
        <>
            <Header firstName={firstName} todayLabel={todayLabel} />

            {/* Accesos rápidos */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <StatCard
                    href={turnosHref(now)}
                    icon={CalendarDays}
                    value={activeToday.length}
                    label="Turnos hoy"
                    hint={data.tomorrowCount ? `Mañana: ${data.tomorrowCount}` : 'Mañana: ninguno'}
                    tone="blue"
                />
                <StatCard
                    href={turnosHref(nextPending?.startsAt)}
                    icon={CalendarClock}
                    value={data.pendingCount}
                    label="Por confirmar"
                    hint={nextPending ? `Próximo: ${when(nextPending.startsAt, now)}` : 'Nada pendiente'}
                    tone={data.pendingCount ? 'amber' : 'gray'}
                />
                <StatCard
                    href="/dashboard/interventions?status=ABIERTA"
                    icon={Wrench}
                    value={data.openOtCount}
                    label={data.isAdmin ? 'OT en curso' : 'Mis OT en curso'}
                    hint="Ver listado"
                    tone="slate"
                />
                <StatCard
                    href="/dashboard/interventions?status=ABIERTA"
                    icon={PackageCheck}
                    value={data.deliveriesToday.length}
                    label="Entregas hoy"
                    hint={
                        data.overdueDeliveries.length
                            ? `${data.overdueDeliveries.length} atrasada${data.overdueDeliveries.length > 1 ? 's' : ''}`
                            : 'Según fecha estimada'
                    }
                    tone={data.overdueDeliveries.length ? 'red' : 'emerald'}
                />
            </div>

            <div className="mt-5 grid grid-cols-1 lg:grid-cols-2 gap-4">
                <TodayAgenda appointments={data.todayAppointments} deliveries={data.deliveriesToday} now={now} />
                <Attention data={data} now={now} />
            </div>

            <div className="mt-4 bg-white p-4 rounded-lg shadow-sm border border-gray-200">
                <RecentInterventionsList
                    interventions={data.openOts}
                    title={data.isAdmin ? 'Trabajos en curso' : 'Mis trabajos en curso'}
                    viewAllHref={
                        data.openOtCount > data.openOts.length ? '/dashboard/interventions?status=ABIERTA' : undefined
                    }
                    totalCount={data.openOtCount}
                />
            </div>

            {data.totals && (
                <p className="mt-4 text-xs text-gray-500 text-center">
                    {data.totals.cars} autos · {data.totals.clients} clientes registrados
                </p>
            )}
        </>
    );
}

// ===============================================
// Componentes
// ===============================================

function Header({ firstName, todayLabel }: { firstName: string; todayLabel: string }) {
    return (
        <div className="mb-4">
            <h1 className="text-2xl font-bold text-gray-900">Hola{firstName ? `, ${firstName}` : ''}</h1>
            <p className="text-sm text-gray-600 first-letter:uppercase">{todayLabel}</p>
        </div>
    );
}

const TONES = {
    blue: 'border-blue-200 bg-blue-50 text-blue-900',
    amber: 'border-amber-300 bg-amber-50 text-amber-900',
    slate: 'border-slate-200 bg-white text-slate-900',
    emerald: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    red: 'border-red-300 bg-red-50 text-red-900',
    gray: 'border-gray-200 bg-white text-gray-700',
} as const;

function StatCard({
    href,
    icon: Icon,
    value,
    label,
    hint,
    tone,
}: {
    href: string;
    icon: React.ElementType;
    value: number;
    label: string;
    hint: string;
    tone: keyof typeof TONES;
}) {
    return (
        <Link
            href={href}
            className={`group block p-3 rounded-lg border shadow-sm hover:shadow transition ${TONES[tone]}`}
        >
            <div className="flex items-center justify-between">
                <span className="text-2xl font-bold">{value}</span>
                <Icon className="w-5 h-5 opacity-70" />
            </div>
            <p className="mt-1 text-sm font-semibold">{label}</p>
            <p className="text-xs opacity-75 flex items-center justify-between">
                <span className="truncate">{hint}</span>
                <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-60 group-hover:opacity-100" />
            </p>
        </Link>
    );
}

function Panel({
    title,
    icon: Icon,
    action,
    children,
}: {
    title: string;
    icon: React.ElementType;
    action?: { href: string; label: string };
    children: React.ReactNode;
}) {
    return (
        <section className="bg-white p-4 rounded-lg shadow-sm border border-gray-200">
            <div className="flex items-center justify-between mb-3 border-b border-gray-100 pb-2">
                <h2 className="text-base font-semibold text-gray-800 flex items-center gap-2">
                    <Icon className="w-4 h-4 text-blue-600" />
                    {title}
                </h2>
                {action && (
                    <Link
                        href={action.href}
                        className="text-xs font-medium text-blue-700 hover:underline inline-flex items-center min-h-11 px-1"
                    >
                        {action.label}
                        <ChevronRight className="w-3.5 h-3.5" />
                    </Link>
                )}
            </div>
            {children}
        </section>
    );
}

function TodayAgenda({
    appointments,
    deliveries,
    now,
}: {
    appointments: DashboardAppointment[];
    deliveries: DashboardOt[];
    now: Date;
}) {
    return (
        <Panel title="Hoy en el taller" icon={CalendarDays} action={{ href: turnosHref(now), label: 'Agenda' }}>
            {appointments.length === 0 ? (
                <p className="text-sm text-gray-500 py-2">No hay turnos para hoy.</p>
            ) : (
                <ul className="space-y-2">
                    {appointments.map((ap) => {
                        const canceled = ap.status === 'CANCELADO';
                        const past = ap.startsAt.getTime() < now.getTime();
                        const chip = STATUS_CHIP[ap.status];
                        return (
                            <li
                                key={ap.id}
                                className={`flex items-center gap-3 px-3 py-2 border rounded-md ${
                                    canceled ? 'border-red-100 bg-red-50/40 opacity-70' : 'border-gray-100'
                                }`}
                            >
                                <span
                                    className={`text-sm font-bold tabular-nums w-12 shrink-0 ${
                                        past && !canceled ? 'text-gray-400' : 'text-gray-900'
                                    }`}
                                >
                                    {hhmm(ap.startsAt)}
                                </span>
                                <div className="min-w-0 flex-1">
                                    <p className={`text-sm font-medium text-gray-800 truncate ${canceled ? 'line-through' : ''}`}>
                                        {ap.clientName}
                                        {ap.licensePlate && (
                                            <span className="ml-1.5 text-xs font-semibold text-blue-800">{ap.licensePlate}</span>
                                        )}
                                    </p>
                                    <div className="flex flex-wrap gap-1 mt-0.5">
                                        <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${chip.cls}`}>
                                            {canceled && ap.canceledBy === 'CLIENTE_WHATSAPP' ? 'Canceló el cliente' : chip.label}
                                        </span>
                                        {ap.attendanceConfirmedAt && !canceled && (
                                            <span className="text-[10px] px-1.5 py-0.5 rounded font-medium bg-emerald-100 text-emerald-800">
                                                Asistencia confirmada
                                            </span>
                                        )}
                                    </div>
                                </div>
                                {ap.interventionId ? (
                                    <Link
                                        href={`/dashboard/interventions/${ap.interventionId}`}
                                        className="shrink-0 min-h-10 inline-flex items-center gap-1 px-2 rounded-lg border border-blue-200 text-blue-700 text-xs font-semibold hover:bg-blue-50"
                                    >
                                        <Wrench className="w-3.5 h-3.5" />
                                        OT #{ap.interventionOtNumber ?? ''}
                                    </Link>
                                ) : ap.status === 'CONFIRMADO' ? (
                                    <Link
                                        href={newOtHref(ap)}
                                        title="Abrir OT con los datos de este turno"
                                        className="shrink-0 min-h-10 inline-flex items-center gap-1 px-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
                                    >
                                        <Wrench className="w-3.5 h-3.5" />
                                        Abrir OT
                                    </Link>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            )}

            {deliveries.length > 0 && (
                <div className="mt-4">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2 flex items-center gap-1.5">
                        <PackageCheck className="w-3.5 h-3.5" />
                        Entregas previstas hoy
                    </h3>
                    <ul className="space-y-1.5">
                        {deliveries.map((ot) => (
                            <OtLine key={ot.id} ot={ot} right={ot.estimatedReadyAt ? hhmm(ot.estimatedReadyAt) : ''} />
                        ))}
                    </ul>
                </div>
            )}
        </Panel>
    );
}

function OtLine({ ot, right, tone = 'default' }: { ot: DashboardOt; right: string; tone?: 'default' | 'red' }) {
    return (
        <li>
            <Link
                href={`/dashboard/interventions/${ot.id}`}
                className={`flex items-center justify-between gap-2 px-3 py-2 min-h-11 border rounded-md hover:bg-blue-50 ${
                    tone === 'red' ? 'border-red-200 bg-red-50/50' : 'border-gray-100'
                }`}
            >
                <span className="min-w-0 text-sm text-gray-800 truncate">
                    <span className="font-bold text-blue-600 mr-1.5">OT-{ot.otNumber}</span>
                    <span className="font-semibold">{ot.car.licensePlate}</span>
                    <span className="text-gray-500"> · {ot.description}</span>
                </span>
                <span className={`text-xs font-semibold shrink-0 ${tone === 'red' ? 'text-red-700' : 'text-gray-600'}`}>
                    {right}
                </span>
            </Link>
        </li>
    );
}

type AttentionItem = {
    key: string;
    icon: React.ElementType;
    tone: string;
    title: string;
    detail?: string;
    href: string;
};

function Attention({
    data,
    now,
}: {
    data: NonNullable<Awaited<ReturnType<typeof getDashboardOverview>>>;
    now: Date;
}) {
    const items: AttentionItem[] = [];

    for (const ap of data.pendingAppointments) {
        items.push({
            key: `p-${ap.id}`,
            icon: CalendarClock,
            tone: 'text-amber-600',
            title: `Confirmar turno: ${ap.clientName}${ap.licensePlate ? ` (${ap.licensePlate})` : ''}`,
            detail: when(ap.startsAt, now),
            href: turnosHref(ap.startsAt),
        });
    }
    if (data.pendingCount > data.pendingAppointments.length) {
        items.push({
            key: 'p-more',
            icon: CalendarClock,
            tone: 'text-amber-600',
            title: `${data.pendingCount - data.pendingAppointments.length} turnos más por confirmar`,
            href: turnosHref(),
        });
    }

    for (const ap of data.clientCancellations) {
        items.push({
            key: `c-${ap.id}`,
            icon: XCircle,
            tone: 'text-red-600',
            title: `${ap.clientName} canceló su turno por WhatsApp`,
            detail: `era ${when(ap.startsAt, now)}`,
            href: turnosHref(ap.startsAt),
        });
    }

    for (const ot of data.overdueDeliveries) {
        items.push({
            key: `o-${ot.id}`,
            icon: AlertTriangle,
            tone: 'text-red-600',
            title: `Entrega atrasada: OT-${ot.otNumber} (${ot.car.licensePlate})`,
            detail: ot.estimatedReadyAt ? `prevista ${when(ot.estimatedReadyAt, now)}` : undefined,
            href: `/dashboard/interventions/${ot.id}`,
        });
    }

    if (data.cancelRequestCount) {
        items.push({
            key: 'cancel-req',
            icon: AlertTriangle,
            tone: 'text-orange-600',
            title: data.isAdmin
                ? `${data.cancelRequestCount} OT con pedido de cancelación para aprobar`
                : `${data.cancelRequestCount} OT tuya${data.cancelRequestCount > 1 ? 's' : ''} esperando aprobación de cancelación`,
            href: data.isAdmin ? '/dashboard/interventions?status=PENDIENTE_CANCELACION' : '/dashboard/interventions',
        });
    }

    if (data.historyPendingCount) {
        items.push({
            key: 'hist',
            icon: FileText,
            tone: 'text-violet-600',
            title: `${data.historyPendingCount} pedido${data.historyPendingCount > 1 ? 's' : ''} de historial para autorizar`,
            href: '/dashboard/historial-solicitudes',
        });
    }

    for (const ap of data.proposalsWaiting) {
        items.push({
            key: `w-${ap.id}`,
            icon: Hourglass,
            tone: 'text-sky-600',
            title: `${ap.clientName} todavía no eligió horario`,
            detail: 'propuesta enviada',
            href: turnosHref(ap.startsAt),
        });
    }

    if (data.quotesSentCount) {
        items.push({
            key: 'quotes',
            icon: ClipboardList,
            tone: 'text-gray-500',
            title: `${data.quotesSentCount} presupuesto${data.quotesSentCount > 1 ? 's' : ''} enviado${data.quotesSentCount > 1 ? 's' : ''} sin respuesta`,
            href: '/dashboard/presupuestos?estado=ENVIADO',
        });
    }

    return (
        <Panel title="Requiere atención" icon={AlertTriangle}>
            {items.length === 0 ? (
                <p className="text-sm text-emerald-700 py-2 flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4" />
                    Todo al día: no hay nada pendiente.
                </p>
            ) : (
                <ul className="space-y-1.5">
                    {items.map(({ key, icon: Icon, tone, title, detail, href }) => (
                        <li key={key}>
                            <Link
                                href={href}
                                className="flex items-center gap-3 px-3 py-2 min-h-11 border border-gray-100 rounded-md hover:bg-blue-50 hover:border-blue-200"
                            >
                                <Icon className={`w-4 h-4 shrink-0 ${tone}`} />
                                <span className="min-w-0 flex-1">
                                    <span className="block text-sm text-gray-800 truncate">{title}</span>
                                    {detail && <span className="block text-xs text-gray-500">{detail}</span>}
                                </span>
                                <ChevronRight className="w-4 h-4 text-gray-400 shrink-0" />
                            </Link>
                        </li>
                    ))}
                </ul>
            )}
        </Panel>
    );
}
