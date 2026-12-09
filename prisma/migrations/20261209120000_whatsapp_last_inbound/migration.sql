-- Conversación del bot: hora del último mensaje del cliente (ventana de 24 h de Meta)
ALTER TABLE "WhatsAppConversation" ADD COLUMN "lastInboundAt" TIMESTAMP(3);
