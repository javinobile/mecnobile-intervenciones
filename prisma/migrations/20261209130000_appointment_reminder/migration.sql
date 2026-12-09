-- Turnos: recordatorio por WhatsApp ~24 h antes (uno solo por horario)
ALTER TABLE "Appointment" ADD COLUMN "reminderSentAt" TIMESTAMP(3);
