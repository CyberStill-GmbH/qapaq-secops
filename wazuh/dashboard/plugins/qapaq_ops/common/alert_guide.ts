/*
 * Copyright QAPAQ. SPDX-License-Identifier: Apache-2.0
 */

import { wazuhRuleIdOfTitle } from './vendors';

/**
 * Guía en lenguaje llano de una alerta: qué pasó, cómo saber si es real y qué hacer.
 *
 * Pensada para cualquier persona del equipo, no solo para quien conoce Wazuh. Se elige por
 * el ID de regla citado en el título («… (wazuh 101111)»). Solo describe lo que la regla comprueba
 * (docs/detection-engineering/16): nunca afirma un compromiso que la regla no demuestra.
 */
export interface AlertGuide {
  /** Una frase: qué tipo de situación es. */
  readonly headline: string;
  /** Qué detectó QAPAQ, sin jerga. */
  readonly whatHappened: string;
  /** Cómo confirmar si es un ataque real o un falso positivo. */
  readonly isItReal: readonly string[];
  /** Pasos concretos, en orden. */
  readonly whatToDo: readonly string[];
  /** `act`: actuar ya · `review`: revisar hoy · `info`: informativo. */
  readonly urgency: 'act' | 'review' | 'info';
}

export const URGENCY_LABEL: Readonly<Record<AlertGuide['urgency'], string>> = {
  act: 'Actuar ahora',
  review: 'Revisar hoy',
  info: 'Informativo',
};

// DLP de endpoints (Ferrispector): reglas 101110-101116 (docs/detection-engineering/runbooks/dlp-endpoint.md).
const DLP_SENSITIVE: AlertGuide = {
  urgency: 'review',
  headline: 'Hay datos personales o contraseñas escritas en un archivo de un equipo.',
  whatHappened:
    'Ferrispector revisó las carpetas aprobadas del equipo y encontró un dato sensible (por ejemplo, un DNI o una contraseña en texto). No mueve ni borra el archivo, y no envía su contenido.',
  isItReal: [
    'Pregunta a quien usa el equipo si reconoce el archivo (usa la huella SHA-256 del detalle técnico para ubicarlo).',
    'Es normal si el área puede guardar ese dato y el archivo está en la carpeta autorizada.',
  ],
  whatToDo: [
    'Si el archivo no debería estar ahí, muévelo a la ubicación aprobada o bórralo.',
    'Si es una contraseña real, cámbiala en el sistema donde se usa.',
    'Clasifica la alerta y anota qué se hizo con el archivo.',
  ],
};

const DLP_CREDENTIAL: AlertGuide = {
  urgency: 'act',
  headline: 'Hay una credencial guardada en un archivo de un equipo.',
  whatHappened:
    'Ferrispector encontró una clave o token con formato reconocible (por ejemplo, de GitHub, AWS o una clave privada) en una carpeta aprobada del equipo. Cualquiera con acceso al archivo podría usarla.',
  isItReal: [
    'Confirma con quien usa el equipo si es una credencial real o un ejemplo de pruebas.',
    'Revisa en el servicio de origen si la credencial está vigente y si se usó hace poco.',
  ],
  whatToDo: [
    'Si es real, revócala o rótala ya en el servicio de origen.',
    'Borra el archivo o quita la credencial y guárdala en el gestor de secretos aprobado.',
    'Clasifica la alerta con lo que encontraste en el uso reciente de la credencial.',
  ],
};

const DLP_FINGERPRINT: AlertGuide = {
  urgency: 'act',
  headline: 'Apareció una copia exacta de un documento protegido en un equipo.',
  whatHappened:
    'El archivo tiene la misma huella SHA-256 que un documento registrado como protegido en DLP. Es una copia idéntica, no un documento parecido.',
  isItReal: [
    'Confirma si ese equipo y esa persona deberían tener el documento.',
    'Si es la copia de trabajo autorizada, es normal: considera excluir la carpeta.',
  ],
  whatToDo: [
    'Si no debería estar ahí, pide que se elimine y averigua cómo llegó (correo, USB, descarga).',
    'Si salió del equipo o se compartió, abre un incidente.',
    'Clasifica la alerta con la conclusión.',
  ],
};

const DLP_AGENT_HEALTH: AlertGuide = {
  urgency: 'review',
  headline: 'El agente DLP de un equipo no está funcionando bien.',
  whatHappened:
    'Ferrispector no puede recibir la política del servidor o no puede revisar archivos. Mientras dure, ese equipo puede no estar protegido por completo.',
  isItReal: [
    'Mira en «DLP de endpoints» si el equipo figura sin conexión o revocado.',
    'Si se revocó a propósito, es lo esperado: falta desinstalar Ferrispector en ese equipo.',
  ],
  whatToDo: [
    'Comprueba que el equipo tenga red y que la consola responda.',
    'En el equipo, ejecuta «Diagnosticar RabbitDLP» como administrador: dice si la tarea está detenida, si el agente es antiguo o si no llega al servidor.',
    'Si sigue fallando, reinstala el paquete actual encima; solo si la credencial fue rechazada hace falta una clave nueva.',
    'Clasifica la alerta como benigna con la causa cuando se recupere.',
  ],
};

const DLP_USB_CONNECTED: AlertGuide = {
  urgency: 'info',
  headline: 'Se conectó una memoria o disco USB en un equipo con DLP.',
  whatHappened:
    'Ferrispector registró la llegada de un almacenamiento extraíble con su modelo, serie y tamaño, y la política USB vigente (sin restricción, solo lectura o bloqueo). No envía nombres de archivo.',
  isItReal: ['Es contexto: sirve para investigar otra alerta del mismo equipo o persona.'],
  whatToDo: ['No requiere acción por sí sola.'],
};

const DLP_USB_MANY: AlertGuide = {
  urgency: 'review',
  headline: 'En una hora se conectaron tres o más USB distintos en el mismo equipo.',
  whatHappened:
    'Varios dispositivos de almacenamiento con series diferentes pasaron por el equipo en poco tiempo. Puede ser soporte técnico, pero también la preparación de una copia masiva de datos (MITRE T1052.001).',
  isItReal: [
    'Pregunta al responsable del equipo si fue una tarea de soporte o una entrega de archivos autorizada.',
    'Revisa si hay hallazgos DLP (101110-101112) o cambios FIM del mismo equipo en la misma ventana.',
  ],
  whatToDo: [
    'Si no hay justificación, pasa la política USB a «Solo lectura» o «Bloquear» en DLP de endpoints.',
    'Clasifica la alerta y anota los modelos y series de los dispositivos.',
  ],
};

const DLP_USB_POLICY_ERROR: AlertGuide = {
  urgency: 'review',
  headline: 'Un equipo no pudo aplicar la restricción de USB pedida por el SOC.',
  whatHappened:
    'El agente intentó aplicar la directiva local de almacenamiento extraíble y Windows la rechazó, o ya había otra política (GPO, Intune u otra herramienta) controlando el USB. Mientras dure, el USB puede quedar sin restricción.',
  isItReal: [
    'El código LOCAL_POLICY_CONFLICT indica otra política previa; LOCAL_APPLY_FAILED, un error al escribir la directiva.',
  ],
  whatToDo: [
    'En el equipo, ejecuta «Diagnosticar RabbitDLP» como administrador y revisa la sección USB.',
    'Si hay otra política, decide cuál debe mandar y quita la otra; RabbitDLP no la sobrescribe.',
  ],
};

const DLP_WATCH_ROOT: AlertGuide = {
  urgency: 'review',
  headline: 'Una carpeta vigilada por DLP no está disponible en un equipo.',
  whatHappened:
    'La carpeta aprobada no existe o no se pudo vigilar (por ejemplo, una unidad de red desconectada o una carpeta borrada). El agente sigue en línea, pero esa carpeta queda sin revisar hasta que vuelva.',
  isItReal: ['Confirma con el usuario si la carpeta se movió o si la unidad está desconectada.'],
  whatToDo: [
    'Restaura la carpeta o reinstala RabbitDLP indicando la carpeta correcta.',
    'El agente reintenta cada minuto: la alerta deja de repetirse cuando la carpeta vuelve.',
  ],
};

const RULE_GUIDES: Readonly<Record<string, AlertGuide>> = {
  // DLP de endpoints
  '101110': DLP_SENSITIVE,
  '101111': DLP_CREDENTIAL,
  '101112': DLP_FINGERPRINT,
  '101113': { ...DLP_AGENT_HEALTH, urgency: 'info' },
  '101114': DLP_AGENT_HEALTH,
  '101115': { ...DLP_AGENT_HEALTH, urgency: 'info' },
  '101116': DLP_AGENT_HEALTH,
  '101117': { ...DLP_AGENT_HEALTH, urgency: 'info' },
  '101118': {
    ...DLP_AGENT_HEALTH,
    headline: 'El equipo lleva varios minutos sin confirmar la conexión del agente DLP.',
    whatHappened:
      'Diez latidos fallidos en diez minutos indican una interrupción sostenida entre Ferrispector y la consola. El agente puede seguir revisando archivos, pero su estado remoto no se confirma.',
  },
  '101119': DLP_USB_CONNECTED,
  '101120': DLP_USB_MANY,
  '101121': DLP_USB_POLICY_ERROR,
  '101122': DLP_WATCH_ROOT,
};

/** Guía de una regla por su ID, o `null` si no hay una específica. */
export function guideForRule(ruleId: string | null | undefined): AlertGuide | null {
  return ruleId ? (RULE_GUIDES[ruleId] ?? null) : null;
}

/** Guía de una alerta QAPAQ a partir de su título («… (wazuh 101111)»). */
export function guideForAlertTitle(title: string | null | undefined): AlertGuide | null {
  return title ? guideForRule(wazuhRuleIdOfTitle(title)) : null;
}

/** IDs con guía (para pruebas y documentación). */
export const GUIDED_RULE_IDS: readonly string[] = Object.keys(RULE_GUIDES);
