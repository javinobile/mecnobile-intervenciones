-- Turnos: el cliente confirmó asistencia (o reprogramó) desde el recordatorio de WhatsApp
ALTER TABLE "Appointment" ADD COLUMN "attendanceConfirmedAt" TIMESTAMP(3);
