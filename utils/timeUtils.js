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
 * Parses time string like "14:00" or "02:00 PM" into minutes from midnight
 */
export const parseTimeToMinutes = (timeStr) => {
  if (!timeStr) return 14 * 60; // Default 2:00 PM (840 minutes)

  if (timeStr.includes(':')) {
    const parts = timeStr.trim().split(/[:\s]/);
    let hours = parseInt(parts[0], 10);
    const minutes = parseInt(parts[1], 10) || 0;
    const modifier = parts[2] ? parts[2].toUpperCase() : null;

    if (modifier === 'PM' && hours < 12) hours += 12;
    if (modifier === 'AM' && hours === 12) hours = 0;

    return hours * 60 + minutes;
  }
  return 14 * 60;
};

/**
 * Formats minutes from midnight into 12-hour format e.g. "02:20 PM"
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
 * Calculates start and end time window for a given queue position (1-based)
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
