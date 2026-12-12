export const jarvisIdentity = {
  name: 'JARVIS · Palomares del Campo',
  signature: 'JARVIS\nAsistente de la web de Palomares del Campo',
} as const;

export const receivedMessage =
  'Hola.\n\nSoy JARVIS, el asistente de la web de Palomares del Campo.\n\nHe recibido tu solicitud. Si necesito algún dato, te lo pediré en este mismo hilo.';

export const testQuestionMessage =
  'Para comprobar que podemos continuar por correo, dime qué página quieres cambiar y cómo debería quedar el texto.\n\nPuedes usar un ejemplo ficticio y responder en este mismo hilo. Esta prueba no modifica ni publica la web.';

export const testReplyMessage =
  'He recibido tu respuesta y he confirmado que continúa en el mismo hilo.\n\nLa prueba de conversación ha terminado. Por ahora solo estamos comprobando el correo; todavía no he modificado ni publicado la web.';

export const unreadableReplyMessage =
  'No he podido separar con seguridad tu respuesta del mensaje anterior.\n\nVuelve a escribirla en texto plano, sin incluir la conversación anterior. Así podré identificar lo que me pides.';

export const noReviewMessage =
  'Todavía no hay una versión pendiente de aprobación en este hilo.\n\nLa aprobación se solicita después de preparar un cambio y revisarlo con un enlace de prueba. Por ahora, puedes describir aquí lo que quieres cambiar.';

export const invalidApprovalMessage =
  'Esta orden no corresponde a una versión que pueda aprobarse ahora.\n\nSi tienes una versión pendiente de revisión, utiliza la orden exacta del último correo con enlace de prueba. Envíala en una sola línea, sin copiar el mensaje anterior ni añadir firma.';

export const outdatedReviewMessage =
  'El cambio se ha actualizado desde la versión que revisaste. Necesito que compruebes la nueva versión antes de publicarla.\n\nTe enviaré otro enlace de prueba y una nueva orden de aprobación en este hilo.';

export const blockedMessage =
  'He dejado tu solicitud pendiente de revisión por el responsable.\n\nTe avisaré en este mismo hilo cuando pueda continuar.';

export function previewMessage(summary: string, url: string, code: string): string {
  const accessNote = new URL(url).searchParams.has('_vercel_share')
    ? '\n\nEste enlace es privado y temporal. Si ha caducado, responde en este hilo para pedir otro.'
    : '';
  return `Tu cambio está listo para revisar.\n\n${summary}\n\nAbre este enlace de prueba:\n${url}${accessNote}\n\nSi está bien, responde únicamente con esta línea, sin copiar el correo anterior ni añadir firma:\n\nAPROBAR ${code}\n\nSi quieres ajustar algo, cuéntamelo en este mismo hilo. Prepararé otra versión para revisar.`;
}

export function publishedMessage(url: string): string {
  return `El cambio ya está publicado y he comprobado que la web muestra la nueva versión.\n\nPuedes verlo aquí:\n${url}`;
}

export function administratorMessage(id: string, reason: string): string {
  return `Necesito tu revisión para continuar con la solicitud ${id}.\n\nMotivo: ${reason}.\nConsulta el registro privado para ver los detalles.`;
}

export function renderJarvisMessage(
  text: string,
  mode: 'mail-test' | 'prepare' = 'mail-test',
): string {
  const notice =
    mode === 'mail-test'
      ? 'Prueba de correo: esta respuesta no modifica ni publica la web.'
      : 'Edición en preparación: los cambios aún no están publicados.';
  return `${notice}\n\n${text}\n\n—\n${jarvisIdentity.signature}`;
}
