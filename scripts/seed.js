import dotenv from 'dotenv';
dotenv.config();

import { connectDB } from '../config/db.js';
import { AdminUser } from '../models/AdminUser.js';
import { OfficeSetting } from '../models/OfficeSetting.js';
import { Appointment } from '../models/Appointment.js';
import { AppointmentHistory } from '../models/AppointmentHistory.js';
import { Counter } from '../models/Counter.js';
import { getTodayDateIST, calculateSlotTimes } from '../utils/timeUtils.js';

let seedPromise = null;

export const seedDatabase = async () => {
  try {
    await connectDB();

    const today = getTodayDateIST();
    const currentYear = parseInt(today.slice(0, 4), 10) || new Date().getFullYear();

    // 1. Seed Super Admin User if none exists
    const adminExists = await AdminUser.findOne({ email: 'ceo@zpnanded.gov.in' });
    if (!adminExists) {
      await AdminUser.create({
        name: 'मा. मुख्य कार्यकारी अधिकारी (CEO)',
        email: 'ceo@zpnanded.gov.in',
        password: 'admin123',
        role: 'CEO / Super Admin',
        isActive: true,
        permissions: [
          'manage_office_status',
          'view_queue',
          'complete_appointment',
          'reject_appointment',
          'view_history',
          'manage_settings'
        ]
      });
      console.log('[Seed] Super admin created: ceo@zpnanded.gov.in');
    }

    // 2. Seed Default Office Settings
    let office = await OfficeSetting.findOne({ officeCode: 'zp-ceo-nanded' });
    if (!office) {
      office = await OfficeSetting.create({
        officeCode: 'zp-ceo-nanded',
        officeName: 'Zilla Parishad Nanded - CEO Office',
        officeNameMr: 'जिल्हा परिषद नांदेड - मुख्य कार्यकारी अधिकारी कार्यालय',
        availabilityStatus: 'ONLINE',
        appointmentDurationMinutes: 15,
        openingTime: '14:00',
        closingTime: '17:30',
        timezone: 'Asia/Kolkata',
        helpline: '02462-234567',
        lastRolloverDate: today
      });
      console.log('[Seed] Office settings initialized (ONLINE).');
    }

    // 3. Seed Initial Appointments if collection is completely empty
    const appointmentCount = await Appointment.countDocuments({ officeCode: 'zp-ceo-nanded' });
    if (appointmentCount === 0) {
      console.log('[Seed] Seeding initial active and history appointments...');

      const initialActive = [
        {
          applicantName: 'राहुल मारोतीराव पाटील (Rahul Patil)',
          mobileNumber: '9822123456',
          reason: 'रस्ता बांधकाम तक्रार (Road Construction Quality Issue)',
          category: 'roads',
          issueDetails: 'नांदेड ते आलेगाव रस्त्याचे डांबरीकरण निकृष्ट दर्जाचे झाले असून ठिकठिकाणी खड्डे पडले आहेत. चौकशी व्हावी.',
          sourceLocation: 'नांदेड शहर (Nanded)',
          district: 'नांदेड (Nanded)',
          taluka: 'Nanded'
        },
        {
          applicantName: 'समीर युनूस पठाण (Sameer Pathan)',
          mobileNumber: '9421345678',
          reason: 'जल जीवन मिशन पाणी पुरवठा तक्रार (Water Supply Complaint)',
          category: 'water_supply',
          issueDetails: 'लोहा तालुक्यातील कलंबर गावात जल जीवन मिशनची पाईपलाईन ३ महिन्यांपासून अर्धवट पडली आहे.',
          sourceLocation: 'लोहा (Loha)',
          district: 'नांदेड (Nanded)',
          taluka: 'Loha'
        },
        {
          applicantName: 'सुनीता विष्णुपंत गायकवाड (Sunita Gaikwad)',
          mobileNumber: '9765456789',
          reason: 'अंगणवाडी पोषण आहार पुरवठा (Anganwadi Nutrition)',
          category: 'anganwadi',
          issueDetails: 'किनवट तालुक्यातील आदिवासी पाड्यांवरील अंगणवाड्यांमध्ये पोषण आहाराचा नियमित पुरवठा होत नाही.',
          sourceLocation: 'किनवट (Kinwat)',
          district: 'नांदेड (Nanded)',
          taluka: 'Kinwat'
        },
        {
          applicantName: 'आनंदराव बापूराव देशमुख (Anandrao Deshmukh)',
          mobileNumber: '9890567890',
          reason: 'प्राथमिक शाळा वर्गखोल्या दुरुस्ती निधी (School Roof Repair)',
          category: 'education',
          issueDetails: 'हदगाव तालुक्यातील निवघा बाजार जि. प. प्राथमिक शाळेच्या ३ वर्गखोल्यांचे छत पावसाळ्यात गळत आहे.',
          sourceLocation: 'हदगाव (Hadgaon)',
          district: 'नांदेड (Nanded)',
          taluka: 'Hadgaon'
        }
      ];

      for (let i = 0; i < initialActive.length; i++) {
        const item = initialActive[i];
        const seq = i + 1;
        const padded = String(seq).padStart(4, '0');
        const appointmentId = `ZP-${currentYear}-${padded}`;
        const queuePosition = i + 1;

        const { startTime, endTime } = calculateSlotTimes(
          queuePosition,
          office.openingTime,
          office.appointmentDurationMinutes
        );

        await Appointment.create({
          appointmentId,
          trackingToken: `seed_token_${seq}`,
          officeCode: 'zp-ceo-nanded',
          applicantName: item.applicantName,
          mobileNumber: item.mobileNumber,
          reason: item.reason,
          category: item.category,
          issueDetails: item.issueDetails,
          sourceLocation: item.sourceLocation,
          district: item.district,
          taluka: item.taluka,
          queueDate: today,
          queueSequence: seq,
          currentQueuePosition: queuePosition,
          originalQueuePosition: queuePosition,
          estimatedStartTime: startTime,
          estimatedEndTime: endTime,
          status: 'ACTIVE',
          submittedAt: new Date(Date.now() - (4 - i) * 15 * 60 * 1000)
        });
      }

      await Counter.findByIdAndUpdate(
        `seq_zp-ceo-nanded_${today}`,
        { seq: initialActive.length },
        { upsert: true }
      );
      await Counter.findByIdAndUpdate(
        `annual_zp-ceo-nanded_${currentYear}`,
        { seq: initialActive.length },
        { upsert: true }
      );

      const completedApp = await Appointment.create({
        appointmentId: `ZP-${currentYear}-9001`,
        trackingToken: 'seed_hist_1',
        officeCode: 'zp-ceo-nanded',
        applicantName: 'डॉ. सतीश प्रभाकर जोशी (Dr. Satish Joshi)',
        mobileNumber: '9823456701',
        reason: 'प्राथमिक आरोग्य केंद्र नवीन रुग्णवाहिका मंजुरी',
        category: 'health',
        issueDetails: 'मुदखेड प्राथमिक आरोग्य केंद्रासाठी नवीन रुग्णवाहिका उपलब्ध करून दिली जावी.',
        sourceLocation: 'मुदखेड (Mudkhed)',
        district: 'नांदेड (Nanded)',
        taluka: 'Mudkhed',
        queueDate: today,
        queueSequence: 9001,
        currentQueuePosition: null,
        originalQueuePosition: 1,
        status: 'COMPLETED',
        submittedAt: new Date(Date.now() - 3 * 3600 * 1000),
        completedAt: new Date(Date.now() - 2 * 3600 * 1000),
        completedBy: 'मा. मुख्य कार्यकारी अधिकारी (CEO)',
        internalRemarks: [
          {
            text: 'प्रत्यक्ष भेट घेऊन निवेदन स्वीकारले. जिल्हा आरोग्य अधिकाऱ्यांना प्रस्ताव सादर करण्याचे आदेश दिले.',
            author: 'CEO Office',
            timestamp: new Date()
          }
        ]
      });

      await AppointmentHistory.create({
        appointmentId: completedApp.appointmentId,
        appointmentRef: completedApp._id,
        applicantName: completedApp.applicantName,
        mobileNumber: completedApp.mobileNumber,
        reason: completedApp.reason,
        sourceLocation: completedApp.sourceLocation,
        previousStatus: 'ACTIVE',
        newStatus: 'COMPLETED',
        originalQueuePosition: 1,
        adminId: 'admin_ceo',
        adminName: 'मा. मुख्य कार्यकारी अधिकारी (CEO)',
        remarks: 'भेट पूर्ण झाली व तात्काळ कार्यवाहीचे आदेश दिले.',
        actionTimestamp: completedApp.completedAt
      });

      console.log('[Seed] Database initialization finished successfully.');
    }
  } catch (error) {
    console.error('[Seed Error]', error);
    throw error;
  }
};

/**
 * Ensures database is connected and seeded once per cold start
 */
export const ensureDatabaseSeeded = async () => {
  await connectDB();
  if (!seedPromise) {
    seedPromise = seedDatabase().catch((err) => {
      seedPromise = null;
      throw err;
    });
  }
  return seedPromise;
};

// If run directly via CLI
if (process.argv[1]?.endsWith('seed.js')) {
  seedDatabase()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}
