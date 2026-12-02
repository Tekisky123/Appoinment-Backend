import * as webpush from 'web-push';
import mongoose from 'mongoose';

const vapidConfigSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    publicKey: { type: String, required: true },
    privateKey: { type: String, required: true }
  },
  { timestamps: true }
);

const VapidConfig =
  mongoose.models.VapidConfig || mongoose.model('VapidConfig', vapidConfigSchema);

let cachedVapid = null;

/**
 * Loads VAPID keys from environment variables or persists a stable fallback pair in MongoDB
 * so Web Push works reliably on Vercel even if VAPID env vars weren't copied yet.
 */
export const ensureVapidConfigured = async () => {
  if (cachedVapid) return cachedVapid;

  const subject = process.env.VAPID_SUBJECT || 'mailto:ceo@zpnanded.gov.in';
  let publicKey = process.env.VAPID_PUBLIC_KEY || '';
  let privateKey = process.env.VAPID_PRIVATE_KEY || '';

  if (!publicKey || !privateKey) {
    try {
      let stored = await VapidConfig.findById('default_vapid');
      if (!stored) {
        const generated = webpush.generateVAPIDKeys();
        stored = await VapidConfig.create({
          _id: 'default_vapid',
          publicKey: generated.publicKey,
          privateKey: generated.privateKey
        });
      }
      publicKey = stored.publicKey;
      privateKey = stored.privateKey;
    } catch (err) {
      console.warn('[WebPush] Could not load/create stored VAPID keys:', err.message);
      return null;
    }
  }

  webpush.setVapidDetails(subject, publicKey, privateKey);
  cachedVapid = { publicKey, privateKey };
  return cachedVapid;
};

export const getVapidPublicKey = async () => {
  const cfg = await ensureVapidConfigured();
  return cfg?.publicKey || '';
};

/**
 * Sends a Web Push notification to an appointment's subscribed device
 */
export const sendPushToAppointment = async (appointment, payload = {}) => {
  try {
    if (!appointment || !appointment.pushSubscription || !appointment.pushSubscription.endpoint) {
      return { sent: false, reason: 'NO_SUBSCRIPTION' };
    }

    const cfg = await ensureVapidConfigured();
    if (!cfg) {
      return { sent: false, reason: 'VAPID_NOT_CONFIGURED' };
    }

    const officeCode = appointment.officeCode || 'zp-ceo-nanded';
    const tokenParam = appointment.trackingToken
      ? `&token=${encodeURIComponent(appointment.trackingToken)}`
      : '';
    const alertParam = payload.type === 'YOUR_TURN' ? '&turnAlert=1' : '';

    const notificationPayload = JSON.stringify({
      type: payload.type || 'YOUR_TURN',
      title: payload.title || 'जिल्हा परिषद नांदेड | आपला भेट क्रमांक आला आहे',
      body:
        payload.body ||
        'आपला भेट क्रमांक आला आहे. कृपया मुख्य कार्यकारी अधिकारी (CEO) कार्यालयात यावे.',
      appointmentId: appointment.appointmentId,
      url: `/appointment/${officeCode}/success?id=${encodeURIComponent(
        appointment.appointmentId
      )}${tokenParam}${alertParam}`,
      tag: payload.tag || `zp-alert-${appointment.appointmentId}-${payload.type || 'TURN'}`,
      requireInteraction: payload.requireInteraction !== false,
      renotify: true,
      vibrate: [500, 200, 500, 200, 500, 200, 500],
      timestamp: Date.now()
    });

    await webpush.sendNotification(appointment.pushSubscription, notificationPayload, {
      TTL: 600,
      urgency: 'high'
    });

    return { sent: true };
  } catch (error) {
    if (error.statusCode === 410 || error.statusCode === 404) {
      console.warn(`[WebPush] Subscription expired for ${appointment?.appointmentId}`);
    } else {
      console.error(`[WebPush Error] ${appointment?.appointmentId}:`, error.message);
    }
    return { sent: false, reason: error.message };
  }
};
