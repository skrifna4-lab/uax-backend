/**
 * Purificador central de datos académicos UAX (horarios 12h, aulas, cursos, docentes y locución TTS).
 */

const ACCENT_DICTIONARY: Array<[RegExp, string]> = [
  [/\bCALCULO\b/gi, 'Cálculo'],
  [/\bESTADISTICA\b/gi, 'Estadística'],
  [/\bFISICA\b/gi, 'Física'],
  [/\bGESTION\b/gi, 'Gestión'],
  [/\bINVESTIGACION\b/gi, 'Investigación'],
  [/\bMATEMATICA\b/gi, 'Matemática'],
  [/\bMATEMATICAS\b/gi, 'Matemáticas'],
  [/\bINGENIERIA\b/gi, 'Ingeniería'],
  [/\bPROGRAMACION\b/gi, 'Programación'],
  [/\bANALISIS\b/gi, 'Análisis'],
  [/\bADMINISTRACION\b/gi, 'Administración'],
  [/\bCOMUNICACION\b/gi, 'Comunicación'],
  [/\bECONOMIA\b/gi, 'Economía'],
  [/\bETICA\b/gi, 'Ética'],
  [/\bFILOSOFIA\b/gi, 'Filosofía'],
  [/\bLOGICA\b/gi, 'Lógica'],
  [/\bALGORITMICA\b/gi, 'Algorítmica'],
  [/\bDINAMICA\b/gi, 'Dinámica'],
  [/\bESTATICA\b/gi, 'Estática'],
  [/\bQUIMICA\b/gi, 'Química'],
  [/\bTECNOLOGIA\b/gi, 'Tecnología'],
  [/\bMETODOLOGIA\b/gi, 'Metodología'],
  [/\bINFORMATICA\b/gi, 'Informática'],
  [/\bELECTRONICA\b/gi, 'Electrónica'],
  [/\bORGANIZACION\b/gi, 'Organización'],
  [/\bPROBABILIDADES\b/gi, 'Probabilidades'],
  [/\bINFERENCIA\b/gi, 'Inferencia'],
  [/\bDISCRETA\b/gi, 'Discreta'],
  [/\bINTEGRAL\b/gi, 'Integral'],
  [/\bDIFERENCIAL\b/gi, 'Diferencial'],
  [/\bOPERATIVA\b/gi, 'Operativa'],
  [/\bPROCESOS\b/gi, 'Procesos'],
  [/\bNEGOCIO\b/gi, 'Negocio'],
  [/\bNEGOCIOS\b/gi, 'Negocios'],
  [/\bSISTEMAS\b/gi, 'Sistemas'],
  [/\bBASE\b/gi, 'Base'],
  [/\bBASES\b/gi, 'Bases'],
  [/\bDATOS\b/gi, 'Datos'],
  [/\bSALOMON\b/gi, 'Salomón'],
  [/\bQUIÑONES\b/gi, 'Quiñones'],
  [/\bMARTIN\b/gi, 'Martín'],
  [/\bJESUS\b/gi, 'Jesús'],
  [/\bANDRES\b/gi, 'Andrés'],
  [/\bJOSE\b/gi, 'José'],
  [/\bANGEL\b/gi, 'Ángel'],
  [/\bRAUL\b/gi, 'Raúl'],
  [/\bCESAR\b/gi, 'César'],
  [/\bOSCAR\b/gi, 'Óscar'],
  [/\bHECTOR\b/gi, 'Héctor'],
  [/\bVICTOR\b/gi, 'Víctor'],
  [/\bMARIA\b/gi, 'María'],
  [/\bLUCIA\b/gi, 'Lucía'],
  [/\bSOFIA\b/gi, 'Sofía'],
  [/\bSICUANI\b/gi, 'Sicuani'],
  [/\bCUSCO\b/gi, 'Cusco'],
  [/\bQUILLABAMBA\b/gi, 'Quillabamba'],
  [/\bPUERTO\b/gi, 'Puerto'],
  [/\bMALDONADO\b/gi, 'Maldonado'],
];

const LOWERCASE_WORDS = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e', 'en', 'con', 'para', 'por', 'a']);
const ROMAN_NUMERALS = new Set(['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X']);

function toSpanishTitleCase(raw: string, restoreAccents = true): string {
  const words = raw.trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  if (words.length === 0) return '';

  const formatted = words
    .map((word, idx) => {
      const upper = word.toUpperCase();
      if (ROMAN_NUMERALS.has(upper)) {
        return upper;
      }
      const lower = word.toLowerCase();
      if (idx > 0 && LOWERCASE_WORDS.has(lower)) {
        return lower;
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');

  if (!restoreAccents) return formatted;
  let result = formatted;
  for (const [pattern, replacement] of ACCENT_DICTIONARY) {
    result = result.replace(pattern, (match) => {
      // Preservar minúscula inicial si estaba en medio de preposición (no aplica a las palabras del diccionario)
      return match === match.toLowerCase() && result.indexOf(match) > 0
        ? replacement.toLowerCase()
        : replacement;
    });
  }
  return result;
}

/**
 * Convierte "07:00", "13:00", "18:00" o "00:30" a reloj de 12 horas ("7:00 a.m.", "1:00 p.m.", "6:00 p.m.").
 */
export function formatTime12h(time24: string): string {
  const match = String(time24 || '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return time24.trim();

  let hour = Number.parseInt(match[1]!, 10);
  const minute = match[2]!;
  if (Number.isNaN(hour) || hour < 0 || hour > 23) return time24.trim();

  const period = hour >= 12 ? 'p.m.' : 'a.m.';
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:${minute} ${period}`;
}

export function formatTimestamp12hLima(unixSeconds?: number | null): {
  due_12h: string;
  due_time_12h: string;
} {
  if (!unixSeconds || unixSeconds <= 0) {
    return { due_12h: '', due_time_12h: '' };
  }
  const date = new Date(unixSeconds * 1000);
  const datePart = new Intl.DateTimeFormat('es-PE', {
    timeZone: 'America/Lima',
    day: '2-digit',
    month: 'short',
  })
    .format(date)
    .replace(/\.+$/, '');

  const time24 = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Lima',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);

  const time12 = formatTime12h(time24);
  return {
    due_12h: `${datePart}, ${time12}`,
    due_time_12h: time12,
  };
}

/**
 * Extrae código corto limpio del aula:
 * "A - 303, PABELLON ALOCAL FILIAL SICUANI" -> { room: "A-303", pabellon: "A", numero: "303", salonKey: "a_303" }
 */
export function purifyRoom(raw: string): {
  room: string;
  pabellon: string;
  numero: string;
  salonKey: string;
  roomRaw: string;
} {
  const roomRaw = (raw || '').trim();
  if (!roomRaw) {
    return { room: '', pabellon: '', numero: '', salonKey: '', roomRaw: '' };
  }

  const head = roomRaw.split(',')[0]?.trim() || roomRaw;
  const normalizedCode = head.match(/^([A-Za-z]+)\s*[-–]?\s*(\d{2,4}[A-Za-z]?)$/);
  if (normalizedCode) {
    const pabellon = normalizedCode[1]!.toUpperCase();
    const numero = normalizedCode[2]!.toUpperCase();
    const room = `${pabellon}-${numero}`;
    return {
      room,
      pabellon,
      numero,
      salonKey: `${pabellon.toLowerCase()}_${numero.toLowerCase()}`,
      roomRaw,
    };
  }

  const fallbackMatch = roomRaw.match(/\b([A-Ca-c])\s*[-–]\s*(\d{2,4})\b/);
  if (fallbackMatch) {
    const pabellon = fallbackMatch[1]!.toUpperCase();
    const numero = fallbackMatch[2]!;
    const room = `${pabellon}-${numero}`;
    return {
      room,
      pabellon,
      numero,
      salonKey: `${pabellon.toLowerCase()}_${numero}`,
      roomRaw,
    };
  }

  const cleanFallback = head.replace(/\s*,\s*PABELL[OÓ]N.*$/i, '').replace(/\s+/g, ' ').trim();
  const key = cleanFallback
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return {
    room: cleanFallback,
    pabellon: '',
    numero: '',
    salonKey: key,
    roomRaw,
  };
}

/**
 * Purifica nombres largos de Moodle o ERP:
 * - "PRE-P-20262-SICUANI-INGENIERÍA DE SISTEMAS-GESTION DE PROCESOS DE NEGOCIO-4A" -> "Gestión de Procesos de Negocio"
 * - "012026203P28106SIS0884A00" -> courseCode: "SIS088"
 * - "MATEMATICA DISCRETA MAT008" -> "Matemática Discreta", courseCode: "MAT008"
 * - "FIS004 - Laboratorio FISICA - A" -> "Física (Laboratorio)", courseCode: "FIS004"
 */
export function purifyCourseName(
  raw: string,
  moodleShortname?: string | null,
): {
  name: string;
  rawName: string;
  courseCode: string;
  section: string;
  cycle: string;
  campus: string;
  period: string;
} {
  const rawName = (raw || '').trim();
  const short = (moodleShortname || '').trim();

  let courseCode = '';
  if (short) {
    const codeFromShort = short.match(/([A-Z]{2,4}\d{3,4})(\d+[A-Z])?\d*$/i);
    if (codeFromShort?.[1]) {
      courseCode = codeFromShort[1].toUpperCase();
    }
  }

  // Caso 1: Formato largo Moodle PRE-P-20262-SICUANI-CARRERA-NOMBRE CURSO-SECCION
  if (/^(PRE|POS|SEG)-/i.test(rawName) && rawName.includes('-')) {
    const parts = rawName.split('-').map((p) => p.trim()).filter(Boolean);
    const periodRaw = parts.find((p) => /^20\d{3}$/.test(p)) || '';
    const period = periodRaw ? `${periodRaw.slice(0, 4)}-${periodRaw.slice(4)}` : '';

    let section = '';
    if (parts.length >= 2 && /^[1-9]\d?[A-Z]{1,2}$/i.test(parts[parts.length - 1]!)) {
      section = parts.pop()!.toUpperCase();
    }
    const cycle = section.match(/^(\d{1,2})/)?.[1] || '';

    const campusCandidates = ['SICUANI', 'CUSCO', 'QUILLABAMBA', 'PUERTO MALDONADO'];
    const campusRaw = parts.find((p) => campusCandidates.includes(p.toUpperCase())) || '';
    const campus = campusRaw ? toSpanishTitleCase(campusRaw) : '';

    // Extraer el segmento del nombre del curso (después de la carrera)
    let subjectRaw = parts[parts.length - 1] || rawName;
    if (parts.length >= 6) {
      // PRE - P - 20262 - SICUANI - INGENIERÍA DE SISTEMAS - GESTION DE PROCESOS DE NEGOCIO
      subjectRaw = parts.slice(5).join(' - ');
    } else if (parts.length >= 5) {
      subjectRaw = parts.slice(4).join(' - ');
    }

    return {
      name: toSpanishTitleCase(subjectRaw),
      rawName,
      courseCode,
      section,
      cycle,
      campus,
      period,
    };
  }

  // Caso 2: Formato ERP Laboratorio ("FIS004 - Laboratorio FISICA - A")
  const labMatch = rawName.match(/^([A-Z]{2,5}\d{2,4})\s*[-–]\s*Laboratorio\s+(.+?)(?:\s*[-–]\s*([A-Z]\d?))?$/i);
  if (labMatch) {
    const code = (labMatch[1] || courseCode).toUpperCase();
    const subject = toSpanishTitleCase(labMatch[2] || rawName);
    const sec = (labMatch[3] || '').toUpperCase();
    return {
      name: `${subject} (Laboratorio)`,
      rawName,
      courseCode: code,
      section: sec,
      cycle: sec.match(/^(\d{1,2})/)?.[1] || '',
      campus: '',
      period: '',
    };
  }

  // Caso 3: Formato ERP normal ("MATEMATICA DISCRETA MAT008")
  const erpCodeTrail = rawName.match(/^(.+?)\s+([A-Z]{2,5}\d{2,4})$/i);
  if (erpCodeTrail) {
    return {
      name: toSpanishTitleCase(erpCodeTrail[1]!),
      rawName,
      courseCode: erpCodeTrail[2]!.toUpperCase(),
      section: '',
      cycle: '',
      campus: '',
      period: '',
    };
  }

  return {
    name: toSpanishTitleCase(rawName),
    rawName,
    courseCode,
    section: '',
    cycle: '',
    campus: '',
    period: '',
  };
}

/**
 * Purifica nombre del docente:
 * - "CHOQUEHUANCA QUIÑONES, JHON DARWIN" -> "Jhon Darwin Choquehuanca Quiñones"
 * - "QUISPE CHOQQUE DAVID SALOMON" -> "Quispe Choqque David Salomón"
 */
export function purifyTeacherName(raw?: string | null): string {
  const clean = (raw || '').trim().replace(/\s+/g, ' ');
  if (!clean) return '';

  if (clean.includes(',')) {
    const [apellidos, nombres] = clean.split(',', 2);
    const ordered = `${(nombres || '').trim()} ${(apellidos || '').trim()}`.trim();
    return toSpanishTitleCase(ordered, true);
  }
  return toSpanishTitleCase(clean, true);
}

// ============================================================
// Locución natural en español para aulas (A-201..C-804)
// ============================================================
const UNITS_WORD = [
  'cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve',
  'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete',
  'dieciocho', 'diecinueve',
];
const TENS_WORD = ['', 'diez', 'veinte', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const TWENTIES_WORD = [
  'veinte', 'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro',
  'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve',
];
const HUNDREDS_WORD = [
  '', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos',
  'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos',
];

export function numberToSpanishWords(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n >= 1000) return String(n);
  if (n === 100) return 'cien';
  if (n < 20) return UNITS_WORD[n]!;
  if (n < 30) return TWENTIES_WORD[n - 20]!;
  if (n < 100) {
    const ten = Math.floor(n / 10);
    const unit = n % 10;
    return unit === 0 ? TENS_WORD[ten]! : `${TENS_WORD[ten]} y ${UNITS_WORD[unit]}`;
  }
  const hundred = Math.floor(n / 100);
  const rem = n % 100;
  if (rem === 0) return HUNDREDS_WORD[hundred]!;
  return `${HUNDREDS_WORD[hundred]} ${numberToSpanishWords(rem)}`;
}

export function formatRoomSpeechText(roomLabel: string): string {
  const { room, pabellon, numero } = purifyRoom(roomLabel);
  if (pabellon && /^\d{1,3}$/.test(numero)) {
    const numWord = numberToSpanishWords(Number.parseInt(numero, 10));
    return `En el aula ${pabellon}, ${numWord}.`;
  }
  return `En el aula ${room || roomLabel}.`;
}
