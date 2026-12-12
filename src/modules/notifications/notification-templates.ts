import { Language } from '@prisma/client';

type TemplateEntry = Record<Language, { title: string; body: string }>;

const TEMPLATES: Record<string, TemplateEntry> = {
  ORDER_CONFIRMED: {
    EN: {
      title: 'Order Confirmed',
      body: 'Your order {{orderNumber}} has been confirmed.',
    },
    HI: {
      title: 'ऑर्डर की पुष्टि हुई',
      body: 'आपका ऑर्डर {{orderNumber}} कन्फर्म हो गया है।',
    },
    MR: {
      title: 'ऑर्डर निश्चित झाली',
      body: 'तुमची ऑर्डर {{orderNumber}} निश्चित झाली आहे.',
    },
  },
  COD_OTP: {
    EN: {
      title: 'COD Verification OTP',
      body: 'Your OTP to confirm COD order {{orderNumber}} is {{otp}}. Valid for 10 minutes.',
    },
    HI: {
      title: 'COD सत्यापन OTP',
      body: 'COD ऑर्डर {{orderNumber}} कन्फर्म करने के लिए आपका OTP {{otp}} है। यह 10 मिनट के लिए मान्य है।',
    },
    MR: {
      title: 'COD पडताळणी OTP',
      body: 'COD ऑर्डर {{orderNumber}} निश्चित करण्यासाठी तुमचा OTP {{otp}} आहे. हा 10 मिनिटांसाठी वैध आहे.',
    },
  },
  DELIVERY_OTP: {
    EN: {
      title: 'Delivery Verification OTP',
      body: 'Share OTP {{otp}} with the delivery partner for order {{sellerOrderNumber}}. Valid for 2 hours.',
    },
    HI: {
      title: 'डिलीवरी सत्यापन OTP',
      body: 'ऑर्डर {{sellerOrderNumber}} के लिए डिलीवरी पार्टनर को OTP {{otp}} बताएं। यह 2 घंटे के लिए मान्य है।',
    },
    MR: {
      title: 'डिलिव्हरी पडताळणी OTP',
      body: 'ऑर्डर {{sellerOrderNumber}} साठी डिलिव्हरी पार्टनरला OTP {{otp}} द्या. हा 2 तासांसाठी वैध आहे.',
    },
  },
  REFUND_STATUS: {
    EN: {
      title: 'Refund Update ({{status}})',
      body: 'Your refund {{refundNumber}} for ₹{{amountInr}} is {{status}}.',
    },
    HI: {
      title: 'रिफंड अपडेट ({{status}})',
      body: '₹{{amountInr}} का आपका रिफंड {{refundNumber}} अभी {{status}} स्थिति में है।',
    },
    MR: {
      title: 'परतावा अद्यतन ({{status}})',
      body: '₹{{amountInr}} चा तुमचा परतावा {{refundNumber}} सध्या {{status}} स्थितीत आहे.',
    },
  },
  GSTIN_ISSUE: {
    EN: {
      title: 'GSTIN Verification Notice',
      body: 'GSTIN {{gstin}} status updated to {{status}}. Please review your seller compliance dashboard.',
    },
    HI: {
      title: 'GSTIN सत्यापन सूचना',
      body: 'GSTIN {{gstin}} की स्थिति {{status}} हो गई है। कृपया अपने सेलर डैशबोर्ड की जांच करें।',
    },
    MR: {
      title: 'GSTIN पडताळणी सूचना',
      body: 'GSTIN {{gstin}} ची स्थिती {{status}} झाली आहे. कृपया तुमचा सेलर डॅशबोर्ड तपासा.',
    },
  },
  PROMO_CAMPAIGN: {
    EN: {
      title: '{{title}}',
      body: '{{message}}',
    },
    HI: {
      title: '{{title}}',
      body: '{{message}}',
    },
    MR: {
      title: '{{title}}',
      body: '{{message}}',
    },
  },
};

export function renderNotificationTemplate(
  templateKey: string,
  language: Language,
  vars: Record<string, string | number>,
): { title: string; body: string } {
  const entry = TEMPLATES[templateKey];
  const raw = entry?.[language] ?? entry?.[Language.EN] ?? {
    title: String(vars.title ?? templateKey),
    body: String(vars.message ?? ''),
  };

  const replaceVars = (str: string) =>
    str.replace(/\{\{(\w+)\}\}/g, (_, k) =>
      vars[k] !== undefined ? String(vars[k]) : '',
    );

  return {
    title: replaceVars(raw.title),
    body: replaceVars(raw.body),
  };
}
