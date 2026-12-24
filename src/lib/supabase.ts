import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js'
import type { Settings } from '../types'

/**
 * عميل Supabase يُنشأ عند الحاجة فقط.
 * الإعدادات تأتي من متغيرات البيئة عند البناء، أو مما يُدخله
 * المستخدم في شاشة الإعدادات — فلا حاجة لإعادة بناء التطبيق.
 *
 * المفتاح العام (anon) مصمَّم ليكون داخل المتصفح؛ الحماية الحقيقية
 * من سياسات أمان الصفوف (RLS) على الخادم.
 */

const ENV_URL = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ?? ''
const ENV_KEY = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ?? ''

export class SyncError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SyncError'
  }
}

/**
 * تصحيح رابط المشروع تلقائياً.
 * الخطأ الأشيع نسخ رابط لوحة التحكم بدل رابط الـ API:
 *   https://supabase.com/dashboard/project/abcd1234  ←  https://abcd1234.supabase.co
 * كما نقبل معرّف المشروع وحده، ونحذف أي مسار زائد يسبب خطأ
 * «Invalid path specified in request URL».
 */
export function normalizeProjectUrl(input: string): string {
  const raw = (input ?? '').trim()
  if (!raw) return ''

  // رابط لوحة التحكم
  const dashboard = raw.match(/supabase\.(?:com|io)\/dashboard\/project\/([a-z0-9]{8,})/i)
  if (dashboard) return `https://${dashboard[1]}.supabase.co`

  // معرّف المشروع وحده (حروف صغيرة وأرقام بلا نقاط أو شرطات مائلة)
  if (/^[a-z0-9]{16,}$/i.test(raw)) return `https://${raw.toLowerCase()}.supabase.co`

  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
  try {
    // الأصل فقط — أي مسار مثل /rest/v1 أو /auth يُسبب فشل كل الطلبات
    return new URL(withScheme).origin
  } catch {
    return raw.replace(/\/+$/, '')
  }
}

/** رسالة عربية تشرح الخلل في الرابط، أو null إذا كان سليماً */
export function validateProjectUrl(url: string): string | null {
  if (!url) return 'أدخل رابط المشروع.'
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return 'صيغة الرابط غير صحيحة. المطلوب رابط مثل https://abcd1234.supabase.co'
  }
  if (parsed.protocol !== 'https:') return 'يجب أن يبدأ الرابط بـ https.'
  if (/supabase\.(com|io)$/i.test(parsed.hostname) && !parsed.hostname.endsWith('.supabase.co')) {
    return 'هذا رابط لوحة التحكم وليس رابط المشروع. انسخ Project URL من: Project Settings ← API.'
  }
  return null
}

export function supabaseConfig(settings: Settings): { url: string; key: string } {
  return {
    url: normalizeProjectUrl(settings.supabaseUrl || ENV_URL),
    key: (settings.supabaseAnonKey || ENV_KEY).trim(),
  }
}

export function isSyncConfigured(settings: Settings): boolean {
  const { url, key } = supabaseConfig(settings)
  return Boolean(url && key)
}

let cached: { url: string; key: string; client: SupabaseClient } | null = null

export function getSupabase(settings: Settings): SupabaseClient {
  const { url, key } = supabaseConfig(settings)
  if (!url || !key) {
    throw new SyncError('لم تُضبط بيانات المزامنة. افتح «الإعدادات» وأضف رابط المشروع والمفتاح العام.')
  }
  const urlProblem = validateProjectUrl(url)
  if (urlProblem) throw new SyncError(urlProblem)
  if (!key.startsWith('eyJ') && !key.startsWith('sb_')) {
    throw new SyncError(
      'المفتاح لا يبدو صحيحاً. انسخ المفتاح العام (anon public) كاملاً من: Project Settings ← API.',
    )
  }
  if (cached && cached.url === url && cached.key === key) return cached.client

  const client = createClient(url, key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      // التقاط الجلسة القادمة في رابط تأكيد البريد (#access_token=...)
      detectSessionInUrl: true,
      storageKey: 'tashteeb:auth',
    },
  })
  cached = { url, key, client }
  return client
}

/** إعادة ضبط العميل عند تغيير بيانات المشروع */
export function resetSupabase() {
  cached = null
}

/* ------------------------------------------------------------------ */
/* المصادقة                                                            */
/* ------------------------------------------------------------------ */

/** ترجمة رسائل Supabase الإنجليزية إلى عربية مفهومة */
export function translateAuthError(message: string): string {
  const m = message.toLowerCase()
  if (m.includes('invalid path specified in request url')) {
    return 'رابط المشروع غير صحيح — الطلب لم يصل إلى Supabase. انسخ Project URL من: Project Settings ← API (يكون بالشكل https://xxxx.supabase.co) وليس رابط لوحة التحكم.'
  }
  if (m.includes('no api key') || m.includes('invalid api key') || m.includes('invalid jwt')) {
    return 'المفتاح العام غير صحيح. انسخ anon public كاملاً من: Project Settings ← API.'
  }
  if (m.includes('signups not allowed') || m.includes('signup is disabled')) {
    return 'إنشاء الحسابات معطّل في مشروعك. فعّله من: Authentication ← Sign In / Providers ← Email ← Allow new users to sign up.'
  }
  if (m.includes('invalid login credentials')) return 'البريد أو كلمة المرور غير صحيحة.'
  if (m.includes('user already registered')) return 'هذا البريد مسجّل بالفعل — سجّل الدخول بدل إنشاء حساب.'
  if (m.includes('password should be at least')) return 'كلمة المرور قصيرة — استخدم ٦ أحرف على الأقل.'
  if (m.includes('unable to validate email') || m.includes('invalid email')) return 'صيغة البريد غير صحيحة.'
  if (m.includes('email not confirmed')) return 'لم تُفعّل بريدك بعد — افتح رسالة التأكيد في بريدك أولاً.'
  if (m.includes('rate limit') || m.includes('too many')) return 'محاولات كثيرة — انتظر قليلاً ثم أعد المحاولة.'
  if (m.includes('failed to fetch') || m.includes('networkerror') || m.includes('load failed')) {
    return 'تعذّر الوصول إلى مشروع Supabase. الأسباب الشائعة: المشروع متوقف مؤقتاً (Paused) لعدم استخدامه، أو الرابط غير صحيح، أو لا يوجد إنترنت. اضغط «فحص الاتصال» بالأسفل لتحديد السبب.'
  }
  return message
}

/** عنوان التطبيق الحالي — يعود إليه رابط تأكيد البريد بدل العنوان الافتراضي */
export function appUrl(): string {
  return `${window.location.origin}${window.location.pathname}`
}

export async function signUp(settings: Settings, email: string, password: string): Promise<User | null> {
  const { data, error } = await getSupabase(settings).auth.signUp({
    email,
    password,
    options: { emailRedirectTo: appUrl() },
  })
  if (error) throw new SyncError(translateAuthError(error.message))
  return data.user
}

/** إعادة إرسال رسالة التأكيد إلى عنوان التطبيق الصحيح */
export async function resendConfirmation(settings: Settings, email: string): Promise<void> {
  const { error } = await getSupabase(settings).auth.resend({
    type: 'signup',
    email,
    options: { emailRedirectTo: appUrl() },
  })
  if (error) throw new SyncError(translateAuthError(error.message))
}

/**
 * التقاط الجلسة القادمة من رابط التأكيد ثم تنظيف الرابط،
 * حتى لا يبقى التوكن ظاهراً في شريط العنوان أو في سجل التصفح.
 */
export async function consumeAuthRedirect(settings: Settings): Promise<User | null> {
  const hash = window.location.hash
  if (!hash.includes('access_token') && !hash.includes('error_description')) return null
  if (!isSyncConfigured(settings)) return null

  // نلتقط وضع الاستعادة قبل تنظيف الرابط، فالهاش يُمحى بعد قليل
  if (hash.includes('type=recovery')) recoveryPending = true

  try {
    const { data } = await getSupabase(settings).auth.getSession()
    return data.session?.user ?? null
  } finally {
    window.history.replaceState(null, '', appUrl())
  }
}

/**
 * هل فُتح التطبيق من رابط استعادة كلمة المرور؟
 * يُقرأ قبل تنظيف الرابط، لذا نحتفظ بالنتيجة في متغيّر داخلي.
 */
let recoveryPending =
  typeof window !== 'undefined' && window.location.hash.includes('type=recovery')

export function isPasswordRecovery(): boolean {
  return recoveryPending || window.location.hash.includes('type=recovery')
}

export function clearPasswordRecovery(): void {
  recoveryPending = false
}

export interface ConnectionCheck {
  ok: boolean
  message: string
  /** إرشاد عملي لما يفعله المستخدم */
  hint?: string
}

/**
 * فحص الوصول إلى المشروع قبل تسجيل الدخول.
 * يميّز بين «لا إنترنت» و«مشروع متوقف أو رابط خاطئ» و«مفتاح غير صالح»،
 * بدل رسالة شبكة عامة لا تدل على شيء.
 */
export async function checkConnection(settings: Settings): Promise<ConnectionCheck> {
  const { url, key } = supabaseConfig(settings)
  if (!url || !key) {
    return { ok: false, message: 'لم تُضبط بيانات المشروع.', hint: 'أضف الرابط والمفتاح العام.' }
  }

  const urlProblem = validateProjectUrl(url)
  if (urlProblem) return { ok: false, message: urlProblem }

  if (!navigator.onLine) {
    return {
      ok: false,
      message: 'جهازك غير متصل بالإنترنت.',
      hint: 'تحقق من الشبكة ثم أعد المحاولة.',
    }
  }

  let res: Response
  try {
    res = await fetch(`${url}/auth/v1/health`, { headers: { apikey: key } })
  } catch {
    // الطلب لم يصل أصلاً: مشروع متوقف، أو رابط خاطئ، أو حجب من الشبكة
    return {
      ok: false,
      message: `تعذّر الوصول إلى ${url}`,
      hint: 'الأرجح أن مشروع Supabase متوقف مؤقتاً (Paused) لعدم استخدامه لفترة. افتح لوحة تحكم Supabase واضغط Restore project، ثم انتظر دقيقة وأعد المحاولة.',
    }
  }

  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      message: 'المشروع يعمل لكن المفتاح العام مرفوض.',
      hint: 'انسخ anon public من جديد: Project Settings ← API.',
    }
  }
  if (!res.ok) {
    return {
      ok: false,
      message: `المشروع ردّ برمز ${res.status}.`,
      hint: 'لو كان المشروع قيد الاستعادة فانتظر دقيقة وأعد المحاولة.',
    }
  }

  return { ok: true, message: 'الاتصال بالمشروع سليم — المشكلة في البريد أو كلمة المرور.' }
}

/** إرسال رابط استعادة كلمة المرور إلى بريد المستخدم */
export async function sendPasswordReset(settings: Settings, email: string): Promise<void> {
  const { error } = await getSupabase(settings).auth.resetPasswordForEmail(email, {
    redirectTo: appUrl(),
  })
  if (error) throw new SyncError(translateAuthError(error.message))
}

/**
 * ضبط كلمة مرور جديدة. تعمل فقط بعد فتح رابط الاستعادة
 * (أو وأنت مسجّل دخول بالفعل على هذا الجهاز).
 */
export async function updatePassword(settings: Settings, password: string): Promise<void> {
  const { error } = await getSupabase(settings).auth.updateUser({ password })
  if (error) throw new SyncError(translateAuthError(error.message))
  recoveryPending = false
}

export async function signIn(settings: Settings, email: string, password: string): Promise<User> {
  const { data, error } = await getSupabase(settings).auth.signInWithPassword({ email, password })
  if (error) throw new SyncError(translateAuthError(error.message))
  return data.user
}

export async function signOut(settings: Settings): Promise<void> {
  const { error } = await getSupabase(settings).auth.signOut()
  if (error) throw new SyncError(translateAuthError(error.message))
}

export async function currentUser(settings: Settings): Promise<User | null> {
  if (!isSyncConfigured(settings)) return null
  try {
    const { data } = await getSupabase(settings).auth.getSession()
    return data.session?.user ?? null
  } catch {
    return null
  }
}
