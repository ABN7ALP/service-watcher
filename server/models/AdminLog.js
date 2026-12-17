const mongoose = require('mongoose');

const adminLogSchema = new mongoose.Schema({
  admin: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false // 🛡️ feat/lucky-integrity-jackpot: null لتنبيه مُنشأ تلقائياً بالنظام (لا إداري نفَّذه)، كإيقاف فئة حظ عند نفاد الاحتياطي
  },
  action: {
    type: String,
    required: true,
    enum: [
      'login',
      'logout',
      'create_user',
      'update_user',
      'delete_user',
      'ban_user',
      'unban_user',
      'mute_user',
      'unmute_user',
      'approve_deposit',
      'reject_deposit',
      'approve_withdrawal',
      'reject_withdrawal',
      'approve_custom_gift',
      'reject_custom_gift',
      'approve_transaction',
      'reject_transaction',
      'update_permissions',
      'create_gift',
      'update_gift',
      'delete_gift',
      'create_frame',
      'update_frame',
      'delete_frame',
      // 🛡️ hotfix/fix-cosmetic-admin-multipart: مفقودة منذ أول إضافة لـadminController.
      // saveCosmetic/deleteCosmetic (feat/gift-fx-and-cosmetics-base) — كل حفظ/حذف لعنصر
      // فقاعة أو إعلان دخول كان ينجح فعلياً بقاعدة البيانات، ثم يرمي AdminLog.create خطأ
      // validation (قيمة خارج enum) يصل العميل كـ500 "فشل الحفظ" رغم أن العنصر قد حُفظ أصلاً —
      // اكتُشفت أثناء التحقّق المتصفحي لهذا الإصلاح (الحفظ عبر النموذج الحقيقي)
      'create_cosmetic',
      'update_cosmetic',
      'delete_cosmetic',
      'add_music_track',
      'delete_music_track',
      'update_settings',
      'system_maintenance',
      'manual_transaction',
      'ip_ban',
      'mass_notification',
      'transfer_beans_to_withdrawable',
      'reset_withdrawal_pin',
      'create_agent',
      'suspend_agent',
      'activate_agent',
      'set_agent_tier_override',
      'agent_inventory_topup',
      'resolve_agent_report',
      // ✅ feat/announcement-popups: نوافذ الإعلانات المنبثقة (لوحة الإدارة — إنشاء/تحديث/حذف)
      'create_announcement_popup',
      'update_announcement_popup',
      'delete_announcement_popup',
      // 🛡️ feat/lucky-integrity-jackpot: مفقودة من هذا enum منذ feat/lucky-gifts الأصلية —
      // AdminLog.logAction تبتلع خطأ validation بصمت (راجع تعليقها)، فكل تعديل سابق على فئات/صندوق
      // هدايا الحظ لم يُسجَّل فعلياً بالقاعدة رغم نجاحه. تُضاف هنا لأن هذا الإصلاح يمسّ نفس المسار مباشرة
      'seed_lucky_gift_pool',
      'create_lucky_odds_version',
      'lucky_tier_auto_paused',
      'lucky_tier_resume',
      // 🛡️ PR #200 review (بند 1): تحذير دفعة كبيرة توقّفت جزئياً دون إيقاف الفئة كلها
      'lucky_reserve_warning',
      // 🛡️ fix/lucky-core (بند 1): عجز لا يغطيه الصندوق ولا دفتر أستاذ المنصّة معاً — الفوز
      // يُدفَع كاملاً رغم ذلك (راجع settleLuckyComboClaimInner)، فقط يُسجَّل تنبيهاً حرجاً هنا
      'lucky_pool_deficit'
    ]
  },
  targetUser: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  targetEntity: {
    type: String,
    enum: ['user', 'transaction', 'withdrawal', 'gift', 'frame', 'system', 'battle', 'announcement_popup', null],
    default: null
  },
  entityId: mongoose.Schema.Types.ObjectId,
  details: mongoose.Schema.Types.Mixed,
  ipAddress: String,
  userAgent: String,
  location: {
    country: String,
    city: String,
    timezone: String
  },
  severity: {
    type: String,
    enum: ['info', 'warning', 'error', 'critical'],
    default: 'info'
  },
  changes: {
    before: mongoose.Schema.Types.Mixed,
    after: mongoose.Schema.Types.Mixed
  },
  isAutomated: {
    type: Boolean,
    default: false
  },
  responseTime: Number, // in milliseconds
  error: String
}, {
  timestamps: true
});

// Indexes
adminLogSchema.index({ admin: 1, createdAt: -1 });
adminLogSchema.index({ action: 1, createdAt: -1 });
adminLogSchema.index({ targetUser: 1, createdAt: -1 });
adminLogSchema.index({ severity: 1, createdAt: -1 });

// Pre-save hook to add location if available
adminLogSchema.pre('save', function(next) {
  if (this.ipAddress && !this.location) {
    // In production, you would use a geolocation service
    // This is just a placeholder
    this.location = {
      country: 'Unknown',
      city: 'Unknown',
      timezone: 'UTC'
    };
  }
  next();
});

// Static method to log admin action
adminLogSchema.statics.logAction = async function(data) {
  try {
    const log = new this(data);
    await log.save();
    return log;
  } catch (error) {
    console.error('Failed to log admin action:', error);
    return null;
  }
};

// Static method to get logs with filters
adminLogSchema.statics.getFilteredLogs = async function(filters = {}, page = 1, limit = 50) {
  const query = {};
  
  if (filters.admin) query.admin = filters.admin;
  if (filters.action) query.action = filters.action;
  if (filters.targetUser) query.targetUser = filters.targetUser;
  if (filters.severity) query.severity = filters.severity;
  if (filters.startDate || filters.endDate) {
    query.createdAt = {};
    if (filters.startDate) query.createdAt.$gte = new Date(filters.startDate);
    if (filters.endDate) query.createdAt.$lte = new Date(filters.endDate);
  }
  if (filters.search) {
    query.$or = [
      { 'details': { $regex: filters.search, $options: 'i' } },
      { 'error': { $regex: filters.search, $options: 'i' } }
    ];
  }

  const total = await this.countDocuments(query);
  const logs = await this.find(query)
    .populate('admin', 'username profileImage')
    .populate('targetUser', 'username')
    .sort('-createdAt')
    .limit(limit)
    .skip((page - 1) * limit);

  return {
    logs,
    total,
    pages: Math.ceil(total / limit),
    currentPage: page
  };
};

// Method to get readable action name
adminLogSchema.methods.getActionName = function() {
  const actionNames = {
    'login': 'تسجيل الدخول',
    'logout': 'تسجيل الخروج',
    'create_user': 'إنشاء مستخدم',
    'update_user': 'تحديث مستخدم',
    'delete_user': 'حذف مستخدم',
    'ban_user': 'حظر مستخدم',
    'unban_user': 'إلغاء حظر مستخدم',
    'mute_user': 'كتم مستخدم',
    'unmute_user': 'إلغاء كتم مستخدم',
    'approve_deposit': 'موافقة على شحن',
    'reject_deposit': 'رفض شحن',
    'approve_withdrawal': 'موافقة على سحب',
    'reject_withdrawal': 'رفض سحب',
    'approve_custom_gift': 'موافقة على هدية مخصّصة',
    'reject_custom_gift': 'رفض هدية مخصّصة',
    'update_permissions': 'تحديث الصلاحيات',
    'create_gift': 'إنشاء هدية',
    'update_gift': 'تحديث هدية',
    'delete_gift': 'حذف هدية',
    'create_frame': 'إنشاء إطار',
    'update_frame': 'تحديث إطار',
    'delete_frame': 'حذف إطار',
    'update_settings': 'تحديث الإعدادات',
    'system_maintenance': 'صيانة النظام',
    'manual_transaction': 'معاملة يدوية',
    'ip_ban': 'حظر IP',
    'mass_notification': 'إشعار جماعي',
    'transfer_beans_to_withdrawable': 'تحويل ألماس إلى قابل للسحب',
    'create_announcement_popup': 'إنشاء نافذة إعلان',
    'update_announcement_popup': 'تحديث نافذة إعلان',
    'delete_announcement_popup': 'حذف نافذة إعلان'
  };
  
  return actionNames[this.action] || this.action;
};

const AdminLog = mongoose.model('AdminLog', adminLogSchema);
module.exports = AdminLog;
