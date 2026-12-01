// Asia/Kolkata (IST) Timezone Utilities

export const TIMEZONE = 'Asia/Kolkata';

/**
 * Returns current date string in IST formatted as YYYY-MM-DD
 */
export const getTodayDateIST = () => {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  return formatter.format(now);
};

/**
 * Formats any Date or ISO string into 12-hour IST time e.g. "03:25 PM"
 */
export const formatTimeIST = (date = new Date()) => {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return '03:00 PM';

  return new Intl.DateTimeFormat('en-IN', {
    timeZone: TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  }).format(d);
};

/**
 * Calculates start and end time window based on actual arrival time plus 5-minute buffer.
 * Gives the citizen a 5-minute transit window from registration to the CEO cabin.
 * E.g. Citizen arrives at 3:20 PM -> slot is 03:25 PM – 03:45 PM.
 *
 * @param {Date|string} date - Original booking Date or ISO string
 * @param {number} durationMinutes - Duration per appointment (default: 20 mins)
 * @param {number} bufferMinutes - Grace buffer from arrival (default: 5 mins)
 */
export const formatTimeRangeFromDate = (date = new Date(), durationMinutes = 20, bufferMinutes = 5) => {
  const start = date instanceof Date ? date : new Date(date);
  const validStart = isNaN(start.getTime()) ? new Date() : start;

  // Add 5-minute buffer from current arrival/booking time!
  const bufferedStart = new Date(validStart.getTime() + bufferMinutes * 60000);
  const end = new Date(bufferedStart.getTime() + durationMinutes * 60000);

  const startTime = formatTimeIST(bufferedStart);
  const endTime = formatTimeIST(end);

  return {
    startTime,
    endTime,
    estimatedWindow: `${startTime} – ${endTime}`
  };
};

/**
 * Extends or shifts an appointment slot by specified minutes (default +5 minutes).
 */
export const extendSlotTimeByMinutes = (startTimeStr, endTimeStr, extendMinutes = 5, durationMinutes = 20) => {
  const startMin = parseTimeToMinutes(startTimeStr) + extendMinutes;
  let endMin = parseTimeToMinutes(endTimeStr);

  if (isNaN(endMin) || endMin <= startMin) {
    endMin = startMin + durationMinutes;
  } else {
    endMin += extendMinutes;
  }

  const startTime = formatMinutesTo12h(startMin);
  const endTime = formatMinutesTo12h(endMin);

  return {
    startTime,
    endTime,
    estimatedWindow: `${startTime} – ${endTime}`
  };
};

/**
 * Returns current real-time dynamic date & time in IST
 */
export const getCurrentDateTimeIST = () => {
  const now = new Date();
  return {
    iso: now.toISOString(),
    date: getTodayDateIST(),
    time: formatTimeIST(now)
  };
};

/**
 * Parses time string like "14:00" or "02:00 PM" into minutes from midnight
 */
export const parseTimeToMinutes = (timeStr) => {
  if (!timeStr) return 15 * 60; // Default 3:00 PM (900 minutes)

  if (timeStr.includes(':')) {
    const parts = timeStr.trim().split(/[:\s]/);
    let hours = parseInt(parts[0], 10);
    const minutes = parseInt(parts[1], 10) || 0;
    const modifier = parts[2] ? parts[2].toUpperCase() : null;

    if (modifier === 'PM' && hours < 12) hours += 12;
    if (modifier === 'AM' && hours === 12) hours = 0;

    return hours * 60 + minutes;
  }
  return 15 * 60;
};

/**
 * Formats minutes from midnight into 12-hour format e.g. "03:25 PM"
 */
export const formatMinutesTo12h = (totalMinutes) => {
  let normalized = Math.max(0, totalMinutes);
  let hours = Math.floor(normalized / 60) % 24;
  const minutes = normalized % 60;
  const period = hours >= 12 ? 'PM' : 'AM';

  hours = hours % 12;
  if (hours === 0) hours = 12;

  const paddedH = hours < 10 ? `0${hours}` : `${hours}`;
  const paddedM = minutes < 10 ? `0${minutes}` : `${minutes}`;

  return `${paddedH}:${paddedM} ${period}`;
};

/**
 * Legacy slot calculator - kept for compatibility
 */
export const calculateSlotTimes = (position, openingTimeStr = '14:00', durationMinutes = 20) => {
  const baseMinutes = parseTimeToMinutes(openingTimeStr);
  const slotIndex = Math.max(0, position - 1);
  const startMinutes = baseMinutes + slotIndex * durationMinutes;
  const endMinutes = startMinutes + durationMinutes;

  return {
    startTime: formatMinutesTo12h(startMinutes),
    endTime: formatMinutesTo12h(endMinutes),
    estimatedWindow: `${formatMinutesTo12h(startMinutes)} – ${formatMinutesTo12h(endMinutes)}`
  };
};
