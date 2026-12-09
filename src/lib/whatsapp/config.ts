/** Configuración Meta WhatsApp Cloud API desde env. */

export function isWhatsAppConfigured(): boolean {
    return Boolean(
        process.env.WHATSAPP_ACCESS_TOKEN &&
            process.env.WHATSAPP_PHONE_NUMBER_ID &&
            !process.env.WHATSAPP_ACCESS_TOKEN.includes('your_') &&
            !process.env.WHATSAPP_PHONE_NUMBER_ID.includes('your_')
    );
}

export function getWhatsAppConfig() {
    return {
        accessToken: process.env.WHATSAPP_ACCESS_TOKEN || '',
        phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
        apiVersion: process.env.WHATSAPP_API_VERSION || 'v21.0',
        appSecret: process.env.META_APP_SECRET || '',
        verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || '',
        businessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '',
        appId: process.env.META_APP_ID || '',
        templateConfirmado: process.env.WHATSAPP_TEMPLATE_TURNO_CONFIRMADO || 'turno_confirmado',
        templateAlternativas: process.env.WHATSAPP_TEMPLATE_TURNO_ALTERNATIVAS || 'turno_alternativas',
        templateRecordatorio: process.env.WHATSAPP_TEMPLATE_TURNO_RECORDATORIO || 'turno_recordatorio',
        templateHistorialAprobado:
            process.env.WHATSAPP_TEMPLATE_HISTORIAL_APROBADO || 'historial_aprobado',
        templateHistorialRechazado:
            process.env.WHATSAPP_TEMPLATE_HISTORIAL_RECHAZADO || 'historial_rechazado',
        templateLanguage: process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'es_AR',
    };
}

/**
 * Recordatorios automáticos de turnos. Activos por defecto en producción;
 * en desarrollo solo con `WHATSAPP_REMINDERS_ENABLED=true` (para no escribirle a
 * clientes reales desde una copia local de la base).
 */
export function areAppointmentRemindersEnabled(): boolean {
    const flag = process.env.WHATSAPP_REMINDERS_ENABLED?.trim().toLowerCase();
    if (flag === 'true' || flag === '1') return true;
    if (flag === 'false' || flag === '0') return false;
    return process.env.NODE_ENV === 'production';
}

export const WHATSAPP_BOT_EMAIL = 'whatsapp-bot@mecnobile.local';

/** Teléfono que se muestra en "Hablar con el taller". Configurable por env. */
export const DEFAULT_WORKSHOP_CONTACT_PHONE = '3482220236';

export function getWorkshopContactPhone(): string {
    return process.env.WORKSHOP_CONTACT_PHONE?.trim() || DEFAULT_WORKSHOP_CONTACT_PHONE;
}
