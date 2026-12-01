import * as webpush from 'web-push';

let isConfigured = false;

const configureWebPush = () => {
  if (isConfigured) return true;
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || 'mailto:ceo@zpnanded.gov.in';

  if (publicKey && privateKey) {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    isConfigured = true;
    return true;
  }
  return false;
};

export const getVapidPublicKey = () => {
  return process.env.VAPID_PUBLIC_KEY || '';
};

/**
 * Sends a Web Push notification to an appointment's subscribed device (wakes lock screen / closed tab)
 */
export const sendPushToAppointment = async (appointment, payload = {}) => {
  try {
    if (!appointment || !appointment.pushSubscription || !appointment.pushSubscription.endpoint) {
      return { sent: false, reason: 'NO_SUBSCRIPTION' };
    }

    if (!configureWebPush()) {
      return { sent: false, reason: 'VAPID_NOT_CONFIGURED' };
    }

    const notificationPayload = JSON.stringify({
      title: payload.title || 'जिल्हा परिषद नांदेड | आपला भेट क्रमांक आला आहे',
      body:
        payload.body ||
        'आपला भेट क्रमांक आला आहे. कृपया मुख्य कार्यकारी अधिकारी (CEO) कार्यालयात यावे.',
      appointmentId: appointment.appointmentId,
      url: `/appointment/${appointment.officeCode || 'zp-ceo-nanded'}/success?id=${appointment.appointmentId}`,
      tag: `turn-alert-${appointment.appointmentId}`,
      requireInteraction: true,
      timestamp: Date.now()
    });

    await webpush.sendNotification(appointment.pushSubscription, notificationPayload, {
      TTL: 300,
      urgency: 'high'
    });

    return { sent: true };
  } catch (error) {
    // 410 Gone or 404 Not Found means subscription expired on browser
    if (error.statusCode === 410 || error.statusCode === 404) {
      console.warn(`[WebPush] Subscription expired for ${appointment?.appointmentId}`);
    } else {
      console.error(`[WebPush Error] ${appointment?.appointmentId}:`, error.message);
    }
    return { sent: false, reason: error.message };
  }
};
