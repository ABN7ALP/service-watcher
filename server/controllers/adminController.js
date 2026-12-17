const mongoose = require('mongoose');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const Withdrawal = require('../models/Withdrawal');
const Gift = require('../models/Gift');
const CosmeticItem = require('../models/CosmeticItem');
const AdminLog = require('../models/AdminLog');
const ClientErrorLog = require('../models/ClientErrorLog');
const ClientCompatLog = require('../models/ClientCompatLog');
const SystemHealth = require('../models/SystemHealth');
const WalletReconciliation = require('../models/WalletReconciliation');
const walletService = require('../utils/walletService');

// Admin Dashboard Stats
exports.getDashboardStats = async (req, res) => {
  try {
    const GiftLog = require('../models/GiftLog');
    const DepositIntent = require('../models/DepositIntent');
    const ChatReport = require('../models/ChatReport');
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    // ✅ Promise.allSettled بدل Promise.all: فشل استعلام واحد لا يُسقط لوحة التحكم بالكامل
    const results = await Promise.allSettled([
      User.countDocuments(),                                                     // 0
      Transaction.aggregate([                                                    // 1
        { $match: { type: 'deposit', status: 'completed' } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]),
      Withdrawal.aggregate([                                                     // 2
        { $match: { status: 'completed' } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]),
      Transaction.countDocuments({ type: 'deposit', status: 'pending' }),         // 3
      Withdrawal.countDocuments({ status: 'pending' }),                          // 4
      Transaction.countDocuments({ createdAt: { $gte: new Date(new Date().setHours(0, 0, 0, 0)) } }), // 5
      Transaction.aggregate([                                                    // 6
        { $match: { type: 'deposit', status: 'completed' } },
        { $group: { _id: '$user', total: { $sum: '$amount' } } },
        { $sort: { total: -1 } }, { $limit: 10 },
        { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'u' } },
        { $unwind: '$u' },
        { $project: { _id: '$u._id', username: '$u.username', profileImage: '$u.profileImage', totalDeposited: '$total' } }
      ]),
      GiftLog.aggregate([                                                        // 7
        { $match: { createdAt: { $gte: startOfMonth } } },
        { $group: { _id: '$sender', total: { $sum: '$totalPrice' } } },
        { $sort: { total: -1 } }, { $limit: 10 },
        { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'u' } },
        { $unwind: '$u' },
        { $project: { _id: '$u._id', username: '$u.username', profileImage: '$u.profileImage', totalGifted: '$total' } }
      ]),
      DepositIntent.countDocuments({ status: 'submitted' }),                      // 8
      ChatReport.countDocuments({ status: 'pending' }),                           // 9
      User.countDocuments({ isBanned: true })                                     // 10
    ]);

    results.forEach((r, i) => {
      if (r.status === 'rejected') console.error(`[ADMIN DASHBOARD] فشل الاستعلام رقم ${i}:`, r.reason?.message || r.reason);
    });
    const val = (i, fallback) => (results[i].status === 'fulfilled' ? results[i].value : fallback);

    res.json({
      success: true,
      stats: {
        totalUsers: val(0, 0),
        onlineUsers: 0,
        totalDeposits: val(1, [])[0]?.total || 0,
        totalWithdrawals: val(2, [])[0]?.total || 0,
        pendingDeposits: val(3, 0),
        pendingWithdrawals: val(4, 0),
        todayTransactions: val(5, 0),
        pendingDepositIntents: val(8, 0),
        pendingReports: val(9, 0),
        bannedUsers: val(10, 0)
      },
      // 🗑️ أُزيل "winners" (أكثر الفائزين بلعبة التحدي) مع حذف اللعبة بالكامل — كان أصلاً
      // يعتمد على نوع معاملة 'win' لا يُنشئه أي كود حالي (رصيد الفوز يُحدَّث مباشرة)، فكان
      // دوماً فارغاً، لكن إزالته تماماً أنظف من ترك استعلام ميت يخص لعبة محذوفة
      topUsers: { depositors: val(6, []), gifters: val(7, []) }
    });
  } catch (error) {
    console.error('[ADMIN DASHBOARD ERROR]', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// Manage Users
exports.getUsers = async (req, res) => {
  try {
    const { page = 1, limit = 50, search = '' } = req.query;

    const query = {};
    // 🛡️ إصلاح جذري (مراجعة أمنية — redteam-audit-1، البند #11، Low): كان trimmed يُستخدَم
    // مباشرة بـ$regex بلا أي تعقيم — نفس اتفاقية التعقيم المُستخدَمة أصلاً بـgetClientErrors
    // بهذا الملف وVoiceRoom.listRooms/MusicTrack.search (الحل الجذري الحقيقي: استخدام الدالة
    // المشتركة الموجودة فعلاً queryHelpers.safeSearchRegex بدل تكرار تعقيم مختلف بكل موضع)
    const { safeSearchRegex } = require('../utils/queryHelpers');
    const searchRegex = safeSearchRegex(search, 100);
    if (searchRegex) {
      query.$or = [
        { username: searchRegex },
        { email: searchRegex },
        { customId: searchRegex }
      ];
    }

    const users = await User.find(query)
      .select('-password')
      .sort('-createdAt')
      .limit(limit * 1)
      .skip((page - 1) * limit);

    const total = await User.countDocuments(query);

    res.json({
      success: true,
      users,
      totalPages: Math.ceil(total / limit),
      currentPage: page
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Get User Details
exports.getUserDetails = async (req, res) => {
  try {
    const { userId } = req.params;

    const user = await User.findById(userId).select('-password')
      .populate('friends', 'username profileImage');
    if (!user) {
      return res.status(404).json({ success: false, message: 'المستخدم غير موجود' });
    }

    const transactions = await Transaction.find({ user: userId })
      .sort('-createdAt')
      .limit(100);

    // 🛡️ مراجعة الأمان v2 (البند 2): withdrawalPin نفسه select:false دائماً (لا يُرسَل أبداً) —
    // فقط علم منطقي هنا لإظهار/إخفاء زر "إعادة تعيين رمز السحب" بلوحة الإدارة
    const pinUser = await User.findById(userId).select('withdrawalPin');
    const hasWithdrawalPin = !!pinUser?.withdrawalPin;

    // 🛡️ hotfix (استبدال البينز بالدولار): تفصيل حيّ لمؤهَّل الآن/قيد فترة الأمان/ترويجي —
    // نفس منطق giftRedemptionController.getBeansWBreakdown بالضبط، كي يرى الأدمن سبب "لا يوجد
    // شيء مؤهَّل" لحساب مستخدم محدَّد مباشرةً هنا بدل الحاجة لاستعلام قاعدة بيانات يدوي
    const { getBeansWBreakdown } = require('./giftRedemptionController');
    const SystemSettings = require('../models/SystemSettings');
    const settings = await SystemSettings.getSettings();
    const beansBreakdown = await getBeansWBreakdown(userId, settings.beanHoldHours, null);

    res.json({
      success: true,
      user,
      transactions,
      hasWithdrawalPin,
      beansBreakdown: {
        ...beansBreakdown,
        beansP: user.walletBeansP || 0,
        beanHoldHours: settings.beanHoldHours
      }
    });

  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update User
exports.updateUser = async (req, res) => {
  try {
    const { userId } = req.params;
    const updates = req.body;
    const { admin } = req;

    // Log admin action
    await AdminLog.create({
      admin: admin._id,
      action: 'update_user',
      targetUser: userId,
      details: updates,
      ipAddress: req.ip
    });

    const user = await User.findByIdAndUpdate(
      userId,
      updates,
      { new: true, runValidators: true }
    ).select('-password');

    res.json({
      success: true,
      message: 'تم تحديث بيانات المستخدم',
      user
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Ban User
exports.banUser = async (req, res) => {
  try {
    const { userId } = req.params;
    const { reason, duration = null } = req.body;
    const { admin } = req;

    if (!reason || reason.trim().length < 3) {
      return res.status(400).json({ success: false, message: 'يجب كتابة سبب الحظر' });
    }

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ success: false, message: 'المستخدم غير موجود' });
    if (user.isAdmin) return res.status(403).json({ success: false, message: 'لا يمكن حظر حساب إداري' });

    user.isBanned = true;
    user.banReason = reason.trim();
    // ✅ نضبط banExpires صراحةً دائماً (null = دائم) لمنع بقاء تاريخ انتهاء قديم
    // من حظر مؤقت سابق يتسبب بفك حظر تلقائي خاطئ لاحقاً عند تطبيق حظر دائم جديد
    user.banExpires = duration ? new Date(Date.now() + duration * 24 * 60 * 60 * 1000) : null;
    await user.save();

    await AdminLog.create({
      admin: admin._id, action: 'ban_user', targetUser: userId,
      details: { reason: user.banReason, duration }, severity: 'warning', ipAddress: req.ip
    });

    // ✅ إنفاذ فوري: لو كان متصلاً الآن، يصله إشعار الحظر لحظياً بدل انتظار طلبه القادم
    const io = req.app.get('socketio');
    if (io && user.socketId) {
      io.to(user.socketId).emit('account-banned', {
        reason: user.banReason, banExpires: user.banExpires, isPermanent: !user.banExpires
      });
      // 🛡️ إصلاح جذري (مراجعة أمنية — البند #1): الإشعار وحده لا يكفي — كان يعتمد على التزام
      // العميل بقطع اتصاله بنفسه (قابل للتجاوز بتجاهل الإشعار/تعديل العميل). نقطع اتصال
      // السوكيت فعلياً هنا (بعد إرسال الإشعار له مباشرة)، بالإضافة لفحص verifySocketToken
      // الجديد عند أي محاولة اتصال لاحقة — راجع تعليقه الكامل بـsocketService.js
      require('../services/socketService').forceDisconnectUserSocket(io, user.socketId);
    }

    res.json({
      success: true,
      message: `تم حظر المستخدم ${duration ? `لمدة ${duration} يوم` : 'بشكل دائم'}`,
      user: { id: user._id, username: user.username, isBanned: true, banReason: user.banReason, banExpires: user.banExpires }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Unban User
exports.unbanUser = async (req, res) => {
  try {
    const { userId } = req.params;
    const { admin } = req;

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'المستخدم غير موجود'
      });
    }

    user.isBanned = false;
    user.banReason = null;
    user.banExpires = null;
    await user.save();

    await AdminLog.create({
      admin: admin._id,
      action: 'unban_user',
      targetUser: userId,
      ipAddress: req.ip
    });

    res.json({
      success: true,
      message: 'تم إلغاء حظر المستخدم',
      user: {
        id: user._id,
        username: user.username,
        isBanned: user.isBanned
      }
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Manage Admin Permissions
exports.updatePermissions = async (req, res) => {
  try {
    const { userId } = req.params;
    const { permissions } = req.body;
    const { admin } = req;

    if (!admin.isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'صلاحيات غير كافية'
      });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'المستخدم غير موجود'
      });
    }

    user.adminPermissions = permissions;
    await user.save();

    await AdminLog.create({
      admin: admin._id,
      action: 'update_permissions',
      targetUser: userId,
      details: { permissions },
      ipAddress: req.ip
    });

    res.json({
      success: true,
      message: 'تم تحديث الصلاحيات',
      permissions: user.adminPermissions
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Approve Deposit
exports.approveDeposit = async (req, res) => {
  try {
    const { transactionId } = req.params;
    const { admin } = req;

    // 🛡️ إصلاح جذري (مراجعة أمنية — redteam-audit-1، البند #6): كان الفحص (status!=='pending')
    // وإضافة الرصيد لاحقاً (user.balance += ...; save()) عمليتين منفصلتين بلا أي قفل — أُثبِت
    // فعلياً: 5 طلبات موافقة متزامنة على نفس المعاملة أنتجت رصيداً مُضاعَفاً في 4/5 محاولات.
    // نفس نمط adminReviewCustomGift: حجز ذرّي واحد (findOneAndUpdate بشرط status:'pending')
    // يضمن أن أي محاولة ثانية تصطدم بفشل الحجز نفسه فوراً — لا فرصة لإضافة الرصيد مرتين
    const session = await mongoose.startSession();
    let transaction = null;
    let user = null;
    try {
      await session.withTransaction(async () => {
        transaction = await Transaction.findOneAndUpdate(
          { _id: transactionId, status: 'pending' },
          { $set: { status: 'completed', processedBy: admin._id, processedAt: new Date() } },
          { new: true, session }
        );
        if (!transaction) {
          throw Object.assign(new Error('المعاملة غير موجودة أو تمت معالجتها مسبقاً'), { code: 'ALREADY_PROCESSED' });
        }
        await walletService.post([{
          user: transaction.user, wallet: 'usd_cents', delta: Math.round(transaction.amount * 100), type: 'deposit',
          refType: 'Transaction', refId: transaction._id, idempotencyKey: `${transaction._id}:deposit`
        }], session);
        user = await User.findById(transaction.user).select('balance socketId').session(session);
      });
    } catch (txError) {
      if (txError.code === 'ALREADY_PROCESSED') {
        return res.status(400).json({ success: false, message: txError.message });
      }
      throw txError;
    } finally {
      await session.endSession();
    }

    if (user) {
      const io = req.app.get('socketio');

      // ✅ تحديث الرصيد لحظياً في واجهة المستخدم إن كان متصلاً الآن
      if (io && user.socketId) {
        io.to(user.socketId).emit('balanceUpdate', { newBalance: user.balance });
      }

      // ✅ بوت الموقع: إشعار تفصيلي بنجاح الشحن
      const { sendBotMessage } = require('../utils/botMessenger');
      await sendBotMessage(io, user._id, `تم شحن رصيدك بمبلغ ${transaction.amount}$ بنجاح \nرصيدك الحالي: ${user.balance.toFixed(2)}$`);
    }

    // Log action
    await AdminLog.create({
      admin: admin._id,
      action: 'approve_deposit',
      targetUser: transaction.user,
      details: { amount: transaction.amount },
      ipAddress: req.ip
    });

    // Send notification to user via socket
    // This would be handled in socket handlers

    res.json({
      success: true,
      message: 'تمت الموافقة على الشحن',
      transaction
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Approve Withdrawal
exports.approveWithdrawal = async (req, res) => {
  try {
    const { withdrawalId } = req.params;
    const { admin } = req;

    const withdrawal = await Withdrawal.findById(withdrawalId);
    if (!withdrawal) {
      return res.status(404).json({
        success: false,
        message: 'طلب السحب غير موجود'
      });
    }

    if (withdrawal.status !== 'pending') {
      return res.status(400).json({
        success: false,
        message: 'طلب السحب غير قابلة للمعالجة'
      });
    }

    // Update withdrawal
    withdrawal.status = 'completed';
    withdrawal.processedBy = admin._id;
    withdrawal.processedAt = new Date();
    await withdrawal.save();

    // Update transaction
    await Transaction.findOneAndUpdate(
      { description: { $regex: `طلب سحب.*${withdrawal.amount}` }, user: withdrawal.user },
      {
        status: 'completed',
        processedBy: admin._id,
        processedAt: new Date()
      }
    );

    // Log action
    await AdminLog.create({
      admin: admin._id,
      action: 'approve_withdrawal',
      targetUser: withdrawal.user,
      details: { amount: withdrawal.amount, netAmount: withdrawal.netAmount },
      ipAddress: req.ip
    });

    res.json({
      success: true,
      message: 'تمت الموافقة على السحب',
      withdrawal
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Reject Transaction
exports.rejectTransaction = async (req, res) => {
  try {
    const { transactionId } = req.params;
    const { reason } = req.body;
    const { admin } = req;

    // 🛡️ إصلاح جذري (مراجعة أمنية — redteam-audit-1، البند #6): نفس علّة approveDeposit
    // بالضبط، بل أسوأ — هذي الدالة لم تكن تتحقق من status:'pending' إطلاقاً قبل الرفض،
    // فمعاملة واحدة يمكن رفضها عدة مرات (كل مرة تُضيف استرداداً جديداً للسحب). حجز ذرّي واحد
    // (findOneAndUpdate بشرط status:'pending') يضمن رفضاً واحداً فعلياً بالضبط، والاسترداد
    // (لمعاملات السحب فقط) يُنفَّذ بنفس المعاملة الذرّية — لا فرصة لاسترداد مزدوج
    const session = await mongoose.startSession();
    let transaction = null;
    let refundedUser = null;
    try {
      await session.withTransaction(async () => {
        transaction = await Transaction.findOneAndUpdate(
          { _id: transactionId, status: 'pending' },
          { $set: { status: 'failed', adminNotes: reason, processedBy: admin._id, processedAt: new Date() } },
          { new: true, session }
        );
        if (!transaction) {
          throw Object.assign(new Error('المعاملة غير موجودة أو تمت معالجتها مسبقاً'), { code: 'ALREADY_PROCESSED' });
        }
        // If deposit was rejected, no need to adjust balance
        // If withdrawal was rejected, return reserved balance
        if (transaction.type === 'withdrawal') {
          await walletService.post([{
            user: transaction.user, wallet: 'usd_cents', delta: Math.round(Math.abs(transaction.amount) * 100), type: 'refund',
            refType: 'Transaction', refId: transaction._id, idempotencyKey: `${transaction._id}:refund`
          }], session);
          refundedUser = await User.findById(transaction.user).select('balance socketId').session(session);
        }
      });
    } catch (txError) {
      if (txError.code === 'ALREADY_PROCESSED') {
        return res.status(400).json({ success: false, message: txError.message });
      }
      throw txError;
    } finally {
      await session.endSession();
    }

    const io = req.app.get('socketio');
    const { sendBotMessage } = require('../utils/botMessenger');
    if (refundedUser && io && refundedUser.socketId) {
      // ✅ تحديث الرصيد لحظياً في واجهة المستخدم إن كان متصلاً الآن
      io.to(refundedUser.socketId).emit('balanceUpdate', { newBalance: refundedUser.balance });
    }

    // ✅ بوت الموقع: إشعار المستخدم برفض طلبه والسبب (كان مفقوداً تماماً)
    const reasonText = reason && reason.trim() ? reason.trim() : 'لم يُحدد سبب';
    const botMessage = transaction.type === 'withdrawal'
      ? `❌ تم رفض طلب سحبك بمبلغ ${Math.abs(transaction.amount).toFixed(2)}$.\nالسبب: ${reasonText}\nتم إرجاع المبلغ إلى رصيدك.`
      : `❌ تم رفض طلب شحن رصيدك بمبلغ ${Math.abs(transaction.amount).toFixed(2)}$.\nالسبب: ${reasonText}`;
    await sendBotMessage(io, transaction.user, botMessage);

    await AdminLog.logAction({
      admin: admin._id,
      action: 'reject_transaction',
      targetUser: transaction.user,
      targetEntity: 'transaction',
      entityId: transaction._id,
      details: { reason, transactionType: transaction.type },
      ipAddress: req.ip
    });
    res.json({
      success: true,
      message: 'تم رفض المعاملة',
      transaction
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Manage Gifts
exports.getGifts = async (req, res) => {
  try {
    const gifts = await Gift.find().sort('sortOrder price');
    res.json({
      success: true,
      gifts
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Create/Update Gift
// 🛡️ feat/gift-fx-and-cosmetics-base: رفع فيديو مؤثر الهدية اختياري هنا (نفس نمط استوديو
// الإطارات — الملف ومعه بقية حقول النموذج بطلب واحد). لا أسرار Cloudinary تُسرَّب لأي حاوية
// تطوير أبداً — الرفع يمر دوماً عبر مسار الخادم الحالي هذا فقط (الذي يملك المتغيرات البيئية
// الحقيقية بالإنتاج). giftVideoUpload (multer) يتحقق من mimetype/الحجم أولاً كفلتر أولي رخيص؛
// assertRealType هنا يبقى الفحص الحاسم على البايتات الفعلية قبل أي إرسال لـCloudinary
exports.saveGift = async (req, res) => {
  try {
    const giftData = req.body;
    const { giftId } = req.params;
    const { admin } = req;

    // ✅ feat/missing-admin-controls: الطلب (JSON أو multipart) يرسل luckyTier مسطّحة (قيد
    // multer لا يدعم ترقيم body[lucky][tier])، enum بـGift.lucky.tier يرفض أي قيمة غير
    // null/normal/medium/premium فلا حاجة لتحقق إضافي هنا
    if ('luckyTier' in giftData) {
      giftData.lucky = { tier: giftData.luckyTier || null };
      delete giftData.luckyTier;
    }

    if (req.file) {
      try {
        const { assertRealType, uploadGiftVideo } = require('../utils/cloudinary');
        assertRealType(req.file.buffer, ['video/mp4']);
        const uploaded = await uploadGiftVideo(req.file.buffer);
        giftData.videoUrl = uploaded.secure_url;
      } catch (typeErr) {
        return res.status(400).json({ success: false, message: typeErr.message || 'تعذّر معالجة فيديو الهدية' });
      }
    }

    let gift;
    if (giftId) {
      gift = await Gift.findByIdAndUpdate(giftId, giftData, { new: true });
    } else {
      gift = new Gift(giftData);
      await gift.save();
    }
    // 🛡️ perf/lucky-roundtrips: إبطال فوري لذاكرة إرسال هدايا الحظ المؤقتة بعد أي حفظ إداري
    require('../utils/luckySendCache').invalidateGift(gift._id);

    await AdminLog.create({
      admin: admin._id,
      action: giftId ? 'update_gift' : 'create_gift',
      details: giftData,
      ipAddress: req.ip
    });

    // 🛡️ fix/round-buttons-gift-live-upload: كان كتالوج الهدايا يبقى مؤقَّتاً بذاكرة العميل
    // (giftShopDataCache، حتى 5 دقائق أو حتى إعادة تحميل الصفحة) بصرف النظر عن تعطيل/تفعيل
    // هدية فعلياً من لوحة التحكم — هدية مُعطَّلة تبقى ظاهرة وقابلة للإرسال بصريًا بشيت أي مستخدم
    // فتحه قبل التعديل. بث خفيف لكل العملاء المتصلين: يُبطِل الكاش فوراً فلا يحتاج أي عميل مفتوح
    // أكثر من إعادة فتح شيت الهدايا (لا إعادة تحميل كاملة) ليرى القائمة الصحيحة
    req.app.get('socketio')?.emit('gifts:changed', { version: Date.now() });

    res.json({
      success: true,
      message: giftId ? 'تم تحديث الهدية' : 'تم إنشاء الهدية',
      gift
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Get System Logs
exports.getLogs = async (req, res) => {
  try {
    const { page = 1, limit = 50, action = '', severity = '' } = req.query;
    const result = await AdminLog.getFilteredLogs(
      { action: action || undefined, severity: severity || undefined },
      parseInt(page), parseInt(limit)
    );
    res.json({ success: true, logs: result.logs, totalPages: result.pages, currentPage: result.currentPage });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};


// ✅ سجل أخطاء العميل (الواجهة) — راجع server/controllers/clientErrorController.js
exports.getClientErrors = async (req, res) => {
  try {
    const { page = 1, limit = 50, q = '' } = req.query;
    const query = {};
    if (q && q.trim()) {
      const safe = q.trim().slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.$or = [
        { message: { $regex: safe, $options: 'i' } },
        { username: { $regex: safe, $options: 'i' } },
        { url: { $regex: safe, $options: 'i' } }
      ];
    }
    const pageNum = parseInt(page) || 1;
    const limitNum = parseInt(limit) || 50;
    const [errors, total] = await Promise.all([
      ClientErrorLog.find(query).sort('-createdAt').limit(limitNum).skip((pageNum - 1) * limitNum).lean(),
      ClientErrorLog.countDocuments(query)
    ]);
    res.json({ success: true, errors, totalPages: Math.ceil(total / limitNum), currentPage: pageNum });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// =====================================================
// ✅ room-ux-v2 (بند 5) — "إجماليات" توافق المتصفحات (آخر 30 يوماً، نفس مدة TTL المستند):
// أكثر عائلات/إصدارات متصفحات واجهت فحصاً فاشلاً، وأكثر الميزات نقصاً تحديداً — لا سجل خام
// مُصفَّح (العدد عادة صغير جداً مقارنة بأخطاء الواجهة العامة)، مجموع جاهز مباشرة للوحة التحكم
// =====================================================
exports.getClientCompatStats = async (req, res) => {
  try {
    const [byBrowser, byFeature, byCategory, total] = await Promise.all([
      ClientCompatLog.aggregate([
        { $group: { _id: { uaFamily: '$uaFamily', uaVersion: '$uaVersion' }, count: { $sum: 1 }, lastSeen: { $max: '$createdAt' } } },
        { $sort: { count: -1 } },
        { $limit: 100 }
      ]),
      ClientCompatLog.aggregate([
        { $unwind: '$missingFeatures' },
        { $group: { _id: '$missingFeatures', count: { $sum: 1 } } },
        { $sort: { count: -1 } }
      ]),
      // ✅ مراجعة PR #116: 'in-app' (متصفح تطبيق مدمج/WebRTC وحدها الناقصة) مقابل 'legacy'
      // (متصفح قديم فعلياً) — يوضّح هل مشكلة التوافق الأكبر فعلياً متصفحات تطبيقات مدمجة
      // (لا يحلّها "حدّث متصفحك" إطلاقاً) أو متصفحات قديمة حقيقية
      ClientCompatLog.aggregate([
        { $group: { _id: '$category', count: { $sum: 1 } } },
        { $sort: { count: -1 } }
      ]),
      ClientCompatLog.countDocuments()
    ]);
    res.json({
      success: true,
      total,
      byBrowser: byBrowser.map(b => ({ uaFamily: b._id.uaFamily, uaVersion: b._id.uaVersion, count: b.count, lastSeen: b.lastSeen })),
      byFeature: byFeature.map(f => ({ feature: f._id, count: f.count })),
      byCategory: byCategory.map(c => ({ category: c._id || 'legacy', count: c.count }))
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// =====================================================
// ✅ chore/dependency-health — "صحة النظام": نتائج آخر فحص npm outdated/audit (dependencyHealthJob)
// + عدّادات توافق المتصفحات (PR #116) مجمَّعة لعرض موحّد بلوحة التحكم
// =====================================================
exports.getSystemHealth = async (req, res) => {
  try {
    // ✅ نقرأ بـcheckRunId الأحدث فقط لا كل المجموعة: لو تداخل تشغيلان (تلقائي + يدوي بالتزامن
    // النادر) تبقى القراءة متّسقة بنتائج تشغيل واحد فعلي بدل مزيج من دفعتين مختلفتين
    const [latestRun, clientCompatByCategory] = await Promise.all([
      SystemHealth.findOne().sort({ createdAt: -1 }),
      ClientCompatLog.aggregate([
        { $group: { _id: '$category', count: { $sum: 1 } } }
      ])
    ]);
    const findings = latestRun ? await SystemHealth.find({ checkRunId: latestRun.checkRunId }) : [];

    const vulnerabilities = findings.filter(f => f.type === 'vulnerability');
    const outdated = findings.filter(f => f.type === 'outdated');
    const errors = findings.filter(f => f.type === 'error');

    const severityCounts = { critical: 0, high: 0, moderate: 0, low: 0, info: 0 };
    for (const v of vulnerabilities) {
      if (severityCounts[v.severity] !== undefined) severityCounts[v.severity]++;
    }

    const clientCompat = { legacy: 0, inApp: 0 };
    for (const c of clientCompatByCategory) {
      if (c._id === 'in-app') clientCompat.inApp = c.count;
      else clientCompat.legacy += c.count; // أي قيمة غير 'in-app' (أو null قديمة) تُحسب legacy
    }

    const lastCheckAt = latestRun ? latestRun.createdAt : null;

    res.json({
      success: true,
      lastCheckAt,
      severityCounts,
      vulnerabilities: vulnerabilities.map(v => ({
        package: v.package, severity: v.severity, advisoryTitle: v.advisoryTitle, advisoryUrl: v.advisoryUrl
      })),
      outdated: outdated.map(o => ({
        package: o.package, current: o.current, wanted: o.wanted, latest: o.latest, isMajorUpdate: o.isMajorUpdate
      })),
      errors: errors.map(e => ({ source: e.source, message: e.errorMessage })),
      clientCompat
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ✅ زر "فحص الآن" — يشغّل الفحص مباشرة (محدَّد المعدل بمسار الراوتر: مرة واحدة كل 5 دقائق
// إجمالاً لكل الأدمنز معاً، لا لكل أدمن منفرد — الفحص مُكلف نسبياً (execFile لـnpm) ولا داعي
// لتشغيله بالتوازي من أكثر من مشرف بنفس اللحظة)
exports.runSystemHealthCheckNow = async (req, res) => {
  try {
    const { admin } = req;
    const { runDependencyHealthCheck } = require('../utils/dependencyHealthJob');
    const result = await runDependencyHealthCheck();

    await AdminLog.logAction({
      admin: admin._id,
      action: 'system_maintenance',
      targetEntity: 'system',
      details: { action: 'manual_dependency_health_check', ...result },
      isAutomated: false,
      ipAddress: req.ip
    });
    console.log(`🩺 [SYSTEM HEALTH] فحص يدوي بواسطة ${admin.username || admin._id}: ${result.vulnerabilityCount} ثغرة، ${result.outdatedCount} حزمة قديمة`);

    res.json({ success: true, message: 'تم تنفيذ الفحص بنجاح', result });
  } catch (error) {
    console.error('[SYSTEM HEALTH] فشل الفحص اليدوي:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// =====================================================
// ✅ "صحة المحفظة" (feat/wallet-ledger-v1): نتائج آخر فحص تصالح walletReconciliationJob —
// نفس نمط getSystemHealth بالضبط (آخر checkRunId فقط، لا كل المجموعة)
// =====================================================
exports.getWalletHealth = async (req, res) => {
  try {
    const latestSummary = await WalletReconciliation.findOne({ type: 'summary' }).sort({ createdAt: -1 });
    if (!latestSummary) {
      return res.json({ success: true, lastCheckAt: null, usersChecked: 0, mismatchCount: 0, liabilityUsd: 0, cashReceivedUsd: 0, mismatches: [] });
    }
    const mismatches = await WalletReconciliation.find({ checkRunId: latestSummary.checkRunId, type: 'mismatch' })
      .populate('user', 'username customId')
      .limit(20);

    res.json({
      success: true,
      lastCheckAt: latestSummary.createdAt,
      usersChecked: latestSummary.usersChecked,
      mismatchCount: latestSummary.mismatchCount,
      liabilityUsd: latestSummary.liabilityUsd,
      cashReceivedUsd: latestSummary.cashReceivedUsd,
      mismatches: mismatches.map(m => ({
        user: m.user ? { id: m.user._id, username: m.user.username, customId: m.user.customId } : null,
        wallet: m.wallet, ledgerSum: m.ledgerSum, cachedBalance: m.cachedBalance, diff: m.diff
      }))
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ✅ زر "فحص الآن" — نفس منطق runSystemHealthCheckNow (التحديد بمعدَّل مُطبَّق بمسار الراوتر)
exports.runWalletHealthCheckNow = async (req, res) => {
  try {
    const { admin } = req;
    const { runWalletReconciliation } = require('../utils/walletReconciliationJob');
    const result = await runWalletReconciliation();

    await AdminLog.logAction({
      admin: admin._id,
      action: 'system_maintenance',
      targetEntity: 'system',
      details: { action: 'manual_wallet_reconciliation_check', ...result },
      isAutomated: false,
      ipAddress: req.ip
    });
    console.log(`💰 [WALLET HEALTH] فحص يدوي بواسطة ${admin.username || admin._id}: ${result.mismatchCount} تعارض`);

    res.json({ success: true, message: 'تم تنفيذ الفحص بنجاح', result });
  } catch (error) {
    console.error('[WALLET HEALTH] فشل الفحص اليدوي:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// تعيين/إلغاء صلاحية الوكيل لمستخدم
exports.setAgentStatus = async (req, res) => {
  try {
    const { userId } = req.params;
    const { isAgent, agentWhatsapp } = req.body;
    const { admin } = req;

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'المستخدم غير موجود' });
    }

    user.isAgent = !!isAgent;
    user.agentWhatsapp = isAgent ? (agentWhatsapp || null) : null;
    await user.save();

    await AdminLog.logAction({
      admin: admin._id,
      action: 'update_user',
      targetUser: userId,
      details: { action: 'set_agent_status', isAgent: user.isAgent },
      ipAddress: req.ip
    });

    res.json({
      success: true,
      message: isAgent ? 'تم تعيين المستخدم كوكيل شحن' : 'تم إلغاء صلاحية الوكيل',
      user: { id: user._id, isAgent: user.isAgent, agentWhatsapp: user.agentWhatsapp }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update System Settings
exports.getSystemSettings = async (req, res) => {
  try {
    const SystemSettings = require('../models/SystemSettings');
    const settings = await SystemSettings.getSettings();
    res.json({ success: true, settings });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.updateSystemSettings = async (req, res) => {
  try {
    const SystemSettings = require('../models/SystemSettings');
    const { admin } = req;
    const allowedFields = [
      'coinExchangeRate', 'minPurchaseUSD', 'maxPurchaseUSD',
      'shamCashWallet', 'shamCashHolderName', 'shamCashQrUrl',
      'visaCardNumber', 'visaHolderName',
      'minWithdrawUSD', 'withdrawalFeePer10USD',
      'battleCommissionRate', 'maintenanceMode', 'maintenanceMessage',
      'coinsToUsdRedemptionRate', 'giftRedemptionHaircutPercent', 'maxDailyWithdrawalUSD',
      'pkWinLp', 'pkLossLp', 'pkDrawLp', 'pkSupportLpDivisor', 'pkLpCapPerBattle',
      'pkMinDurationSeconds', 'pkMinSupportCoins', 'pkMaxDailyMatchesPerPair',
      'customGiftDesignFeeCoins', 'customGiftSendPriceCoins',
      // 🛡️ مراجعة ما قبل الدمج v2 (البند 3): توقيت عرض الإطلاق — يُضبَط يدوياً من هنا فقط،
      // لا تلقائياً عند الإقلاع (راجع currentPayoutRatePercent)
      'payoutLaunchPct', 'payoutLaunchStartsAt', 'payoutLaunchEndsAt', 'payoutBasePct', 'payoutHighPct', 'highHostLevel',
      // ✅ شحن الكوينزات عبر شام كاش (feat/wallet-recharge-v1) — راجع depositIntentController.js
      'maxDepositUsd', 'maxOpenDepositIntentsPerUser', 'dailyDepositCapUsd', 'depositIntentExpiryMinutes',
      'depositPackages', 'shamCashBonusPct', 'firstRechargeEnabled', 'firstRechargeMultiplierUpToUsd', 'firstRechargeOfferHours',
      'depositUniqueCentsEnabled',
      // 🛡️ مراجعة الأمان v2 (البند 1 + 2)
      'beanHoldHours', 'withdrawalPinPostResetBlockHours',
      // ✅ feat/live-hours-host-center: شروط التأهل لمسبح المضيفين الأسبوعي
      'poolMinHours', 'poolMinBeans', 'poolMinListeners'
    ];
    const updates = {};
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        // ✅ تواريخ الإطلاق تصل كنصّ ISO من الواجهة — null صريح يعني "لا تاريخ" (العرض لم يبدأ/لا نهاية محدَّدة)
        if ((field === 'payoutLaunchStartsAt' || field === 'payoutLaunchEndsAt') && req.body[field] !== null) {
          updates[field] = new Date(req.body[field]);
        } else {
          updates[field] = req.body[field];
        }
      }
    }
    updates.updatedBy = admin._id;

    const settings = await SystemSettings.findOneAndUpdate(
      { singletonKey: 'main' }, updates, { new: true, upsert: true, runValidators: true }
    );

    await AdminLog.logAction({
      admin: admin._id, action: 'update_settings', details: updates, severity: 'warning', ipAddress: req.ip
    });

    res.json({ success: true, message: 'تم تحديث الإعدادات بنجاح', settings });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 🛡️ feat/lucky-integrity-jackpot (بند A2+A3): يستبدل updateLuckyGiftTiers القديمة بالكامل —
// كل حفظ ينشئ نسخة LuckyOddsVersion جديدة غير قابلة للتعديل (لا يُستبدَل حقل بالمكان) بعد
// التحقق (ppm=1,000,000، سقف RTP، host+room+RTP≤97٪، سبب إلزامي — راجع luckyOddsValidation.js)
exports.updateLuckyGiftTiers = async (req, res) => {
  try {
    const LuckyOddsVersion = require('../models/LuckyOddsVersion');
    const { validateOddsTable } = require('../utils/luckyOddsValidation');
    const { admin } = req;
    const { tier, odds, hostPct, roomPct, poolPct, reason, kind } = req.body;
    const tableKind = kind === 'luckyHour' ? 'luckyHour' : 'base';

    if (!['normal', 'medium', 'premium'].includes(tier)) {
      return res.status(400).json({ success: false, message: 'فئة غير صالحة' });
    }

    let rtp, rtpPpm;
    try {
      ({ rtp, rtpPpm } = validateOddsTable(tier, { odds, hostPct, roomPct, poolPct, reason }, tableKind));
    } catch (validationError) {
      return res.status(400).json({ success: false, message: validationError.message });
    }

    const created = await LuckyOddsVersion.createVersion({
      tier, kind: tableKind, odds, hostPct: Number(hostPct), roomPct: Number(roomPct), poolPct: Number(poolPct),
      rtpPpm, reason, createdBy: admin._id
    });
    require('../utils/luckySendCache').invalidateOddsTables();

    await AdminLog.logAction({
      admin: admin._id, action: 'create_lucky_odds_version',
      details: { tier, kind: tableKind, version: created.version, rtp, reason, sha256: created.sha256 },
      severity: 'warning', ipAddress: req.ip
    });

    res.json({ success: true, message: `تم إنشاء نسخة جديدة (v${created.version}) لفئة "${tier}"`, table: created });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ✅ سجلّ كل نسخ الاحتمالات (أي tier/kind) — "من/متى/السبب/قبل-بعد" بالمواصفة؛ كل نسخة تحمل
// كل قيمها بالكامل فـ"قبل/بعد" هو ببساطة مقارنة نسختين متتاليتين من هذا السجلّ
exports.getLuckyOddsHistory = async (req, res) => {
  try {
    const LuckyOddsVersion = require('../models/LuckyOddsVersion');
    const { tier, kind } = req.query;
    const filter = {};
    if (tier) filter.tier = tier;
    if (kind) filter.kind = kind;
    const versions = await LuckyOddsVersion.find(filter).sort({ tier: 1, kind: 1, version: -1 })
      .populate('createdBy', 'username customId').limit(200);
    res.json({ success: true, versions });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 🛡️ بند A4: إعادة فتح فئة أوقفها الاحتياطي تلقائياً — يدوي عمداً بعد تدقيق إداري للصندوق
// (راجع luckyReserve.ensureReserveForUnit)، لا إعادة فتح تلقائية تمنع استنزافاً متكرراً صامتاً
exports.resumeLuckyGiftTier = async (req, res) => {
  try {
    const LuckyGiftPool = require('../models/LuckyGiftPool');
    const { tier } = req.params;
    if (!['normal', 'medium', 'premium'].includes(tier)) {
      return res.status(400).json({ success: false, message: 'فئة غير صالحة' });
    }

    // 🛡️ PR #200 review (بند 2): رفض الاستئناف إن كان الاحتياطي ما زال دون الحد الأدنى —
    // استئناف فئة لا يغطيها الصندوق بعد يُعيد إيقافها فوراً عند أول وحدة (راجع ensureReserveForUnit)
    const pool = await LuckyGiftPool.getOrCreate(tier);
    const { getActiveTable } = require('../utils/luckyOddsSeed');
    const { getTierMinSafeReserve } = require('../utils/luckyReserve');
    const oddsTable = await getActiveTable(tier, 'base');
    if (oddsTable) {
      const { minSafeReserve } = await getTierMinSafeReserve({ tier, oddsTable });
      if (pool.poolBalance < minSafeReserve) {
        const missing = minSafeReserve - pool.poolBalance;
        return res.status(400).json({
          success: false, code: 'RESERVE_TOO_LOW',
          message: `لا يمكن استئناف فئة "${tier}" — الاحتياطي ما زال دون الحد الأدنى (${minSafeReserve.toLocaleString('en-US')}). يلزم شحن ${missing.toLocaleString('en-US')} عملة إضافية قبل الاستئناف`,
          minSafeReserve, poolBalance: pool.poolBalance, missing
        });
      }
    }

    const updated = await LuckyGiftPool.findOneAndUpdate(
      { tier }, { $set: { paused: false, pausedReason: '', pausedAt: null } }, { new: true, upsert: true }
    );
    await AdminLog.logAction({ admin: req.admin._id, action: 'lucky_tier_resume', details: { tier }, severity: 'warning', ipAddress: req.ip });
    res.json({ success: true, message: `تم استئناف فئة "${tier}"`, pool: updated });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ✅ طلب صريح (عطل الكمية المالي ×66 — "تعريف الإنجاز"): قائمة الكمية المسموحة بمحرّك الكومبو
// (شرائح الشيت) كانت ثابتة بالكود بلا أي ضابط إداري — قابلة للتعديل من هنا الآن
exports.updateComboQuantities = async (req, res) => {
  try {
    const SystemSettings = require('../models/SystemSettings');
    const { admin } = req;
    const { quantities } = req.body;

    try {
      SystemSettings.validateComboQuantities(quantities);
    } catch (validationError) {
      return res.status(400).json({ success: false, message: validationError.message });
    }

    const sorted = [...new Set(quantities.map(Number))].sort((a, b) => a - b);
    const settings = await SystemSettings.findOneAndUpdate(
      { singletonKey: 'main' },
      { comboQuantities: sorted, updatedBy: admin._id },
      { new: true, upsert: true }
    );

    await AdminLog.logAction({
      admin: admin._id, action: 'update_combo_quantities', details: { quantities: sorted }, severity: 'warning', ipAddress: req.ip
    });

    res.json({ success: true, message: 'تم تحديث قائمة الكمية بنجاح', quantities: settings.comboQuantities });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ✅ seed صندوق جائزة فئة — إضافة فقط (لا يسمح بتصفير/تسليب الصندوق من هنا، استخدم المعدّل
// السالب فقط لتصحيح خطأ إدخال سابق وبوعي كامل أنه قد يرفض سحوبات لاحقة لو هبط تحت الصفر)
exports.seedLuckyGiftPool = async (req, res) => {
  try {
    const LuckyGiftPool = require('../models/LuckyGiftPool');
    const { tier } = req.params;
    const amount = Number(req.body.amount);
    if (!['normal', 'medium', 'premium'].includes(tier)) {
      return res.status(400).json({ success: false, message: 'فئة غير صالحة' });
    }
    if (!Number.isFinite(amount) || amount === 0) {
      return res.status(400).json({ success: false, message: 'قيمة التعديل غير صالحة' });
    }
    const pool = await LuckyGiftPool.findOneAndUpdate(
      { tier, poolBalance: { $gte: Math.max(0, -amount) } },
      { $inc: { poolBalance: amount }, $setOnInsert: { tier } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    await AdminLog.logAction({
      admin: req.admin._id, action: 'seed_lucky_gift_pool', details: { tier, amount }, severity: 'warning', ipAddress: req.ip
    });
    res.json({ success: true, message: 'تم تحديث صندوق الفئة', pool });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ✅ feat/missing-admin-controls: نظرة شاملة للوحة "هدايا الحظ" — الفئات الحالية (للتحرير)،
// رصيد صندوق كل فئة، وأحدث المكاسب الكبيرة (×10 فأعلى) لمراقبة استنزاف الصندوق
exports.getLuckyGiftOverview = async (req, res) => {
  try {
    const LuckyGiftPool = require('../models/LuckyGiftPool');
    const LuckyPlatformLedger = require('../models/LuckyPlatformLedger');
    const LuckyGiftLog = require('../models/LuckyGiftLog');
    const Gift = require('../models/Gift');
    const { getActiveTable } = require('../utils/luckyOddsSeed');
    const { getTierMonitoring } = require('../utils/luckyMonitoring');
    const { getTierMinSafeReserve, getTierRecommendedReserve } = require('../utils/luckyReserve');

    const tiers = ['normal', 'medium', 'premium'];
    const [pools, platformLedgers, activeTables, monitoring, giftCounts] = await Promise.all([
      Promise.all(tiers.map((tier) => LuckyGiftPool.getOrCreate(tier))),
      Promise.all(tiers.map((tier) => LuckyPlatformLedger.getOrCreate(tier))),
      Promise.all(tiers.map((tier) => getActiveTable(tier, 'base'))),
      Promise.all(tiers.map((tier) => getTierMonitoring(tier))),
      // 🛡️ مراجعة المالك على PR #203: فئة بلا أي هدية فعلية (lucky.tier مضبوطة لها) لا تستحق
      // ضوء "🟢 سليم" — لا شيء يصرف منها إطلاقاً فالرصيد/RTP لا معنى له بعد
      Promise.all(tiers.map((tier) => Gift.countDocuments({ 'lucky.tier': tier, isActive: true })))
    ]);
    // 🛡️ PR #200 review (بند 1): الحد الأدنى (أرخص هدية×أعلى مضاعف — دونه تتوقف الفئة تلقائياً)
    // والاحتياطي المُوصى به (أغلى هدية×أعلى مضاعف — يغطي أي طلب مفرد) لكل فئة، لعرضهما بالإدارة
    const reserveInfo = await Promise.all(tiers.map(async (tier, i) => {
      const oddsTable = activeTables[i];
      if (!oddsTable) return { tier, minSafeReserve: null, recommendedReserve: null };
      const [minInfo, recInfo] = await Promise.all([
        getTierMinSafeReserve({ tier, oddsTable }),
        getTierRecommendedReserve({ tier, oddsTable })
      ]);
      return { tier, minSafeReserve: minInfo.minSafeReserve, recommendedReserve: recInfo.recommendedReserve };
    }));

    // 🛡️ fix/lucky-core (بند 6 — لوحة إدارة مبسّطة): إحصائية "اليوم" الحقيقية لكل فئة — المُرسَل/
    // المدفوع للاعبين/حصّة المضيف/إيراد المنصّة/RTP الفعلي — من LuckyGiftLog مباشرة (hostShare/
    // platformShare المُسجَّلتان بكل سحبة منذ هذا الإصلاح، راجع settleLuckyComboClaimInner)
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayRows = await LuckyGiftLog.aggregate([
      { $match: { createdAt: { $gte: todayStart } } },
      { $group: { _id: '$tier', totalSent: { $sum: '$price' }, paidToPlayers: { $sum: '$winAmount' }, hostShare: { $sum: '$hostShare' }, platformRevenue: { $sum: '$platformShare' } } }
    ]);
    const today = tiers.map((tier) => {
      const row = todayRows.find((r) => r._id === tier);
      const totalSent = row ? row.totalSent : 0;
      const paidToPlayers = row ? row.paidToPlayers : 0;
      return {
        tier, totalSent, paidToPlayers,
        hostShare: row ? row.hostShare : 0,
        platformRevenue: row ? row.platformRevenue : 0,
        actualRtp: totalSent > 0 ? paidToPlayers / totalSent : null
      };
    });

    const recentBigWins = await LuckyGiftLog.find({ paidMultiplier: { $gte: 10 } })
      .sort({ createdAt: -1 })
      .limit(50)
      .populate('sender', 'username customId')
      .populate('gift', 'name imageUrl');

    res.json({
      success: true,
      activeTables,
      pools: pools.map((p, i) => {
        const r = reserveInfo.find((x) => x.tier === p.tier) || {};
        const belowMinSafeReserve = r.minSafeReserve != null && p.poolBalance < r.minSafeReserve;
        const belowRecommendedReserve = r.recommendedReserve != null && p.poolBalance < r.recommendedReserve;
        // 🛡️ بند 6: ضوء حالة مبسّط — رمادي = لا توجد هدية حظ فعّالة لهذه الفئة أصلاً (لا شيء
        // يُرسَل منها فلا معنى لرصيد/RTP)، أحمر = دون الحد الأدنى (كانت تتوقف الفئة تلقائياً قبل
        // هذا الإصلاح؛ الآن تُموَّل تلقائياً من إيراد المنصّة فلا تتوقف، لكن الضوء يبقى تنبيهاً
        // حقيقياً)، أصفر = فوق الحد الأدنى لكن دون المُوصى به، أخضر = يغطي أي طلب مفرد بأمان
        const hasGifts = giftCounts[i] > 0;
        const statusLight = !hasGifts ? 'gray' : (belowMinSafeReserve ? 'red' : (belowRecommendedReserve ? 'yellow' : 'green'));
        return {
          tier: p.tier, poolBalance: p.poolBalance, paused: p.paused, pausedReason: p.pausedReason, pausedAt: p.pausedAt,
          minSafeReserve: r.minSafeReserve, recommendedReserve: r.recommendedReserve,
          belowMinSafeReserve, statusLight, hasGifts
        };
      }),
      // 🛡️ مراجعة المالك على PR #203 (بند 2): الرصيد قد يكون سالباً الآن (عجز لا يغطيه الصندوق
      // ولا المنصّة معاً — يُدفَع الفوز كاملاً رغم ذلك ويُسجَّل الفارق هنا صراحة، لا يُخفى أبداً)
      platformLedgers: platformLedgers.map((p) => ({ tier: p.tier, platformBalance: p.platformBalance, isDeficit: p.platformBalance < 0 })),
      today,
      monitoring,
      recentBigWins: recentBigWins.map((w) => ({
        user: w.sender?.username || '-',
        gift: w.gift?.name || '-',
        giftImage: w.gift?.imageUrl || '',
        multiplier: w.paidMultiplier,
        amount: w.winAmount,
        tier: w.tier,
        createdAt: w.createdAt
      }))
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ✅ صورتا شرح "أين أجد رقم العملية؟" بنافذة شام كاش — رفع فعلي (لا رابط نصّي)، نفس middleware
// الإيصال (receiptUpload — صور فقط 5MB) + assertRealType الحاسم على البايتات الفعلية هنا أيضاً
exports.uploadShamCashHelpImage = async (req, res) => {
  try {
    const { slot } = req.params;
    if (!['1', '2'].includes(slot)) {
      return res.status(400).json({ success: false, message: 'رقم الصورة غير صالح (1 أو 2 فقط)' });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'الرجاء اختيار صورة' });
    }
    const { assertRealType, uploadShamCashHelpImage: uploadFn } = require('../utils/cloudinary');
    try {
      assertRealType(req.file.buffer, ['image/jpeg', 'image/png', 'image/webp']);
    } catch (typeError) {
      return res.status(400).json({ success: false, message: typeError.message });
    }

    const uploadResult = await uploadFn(req.file.buffer);
    const SystemSettings = require('../models/SystemSettings');
    const field = `shamCashHelpImage${slot}`;
    const settings = await SystemSettings.findOneAndUpdate(
      { singletonKey: 'main' },
      { $set: { [field]: uploadResult.secure_url, updatedBy: req.admin._id } },
      { new: true, upsert: true, runValidators: true }
    );

    await AdminLog.logAction({
      admin: req.admin._id, action: 'update_settings', details: { [field]: uploadResult.secure_url },
      severity: 'info', ipAddress: req.ip
    });

    res.json({ success: true, message: 'تم رفع الصورة بنجاح', settings });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};


// =====================================================
// ✅ تعديل رصيد/كوينز مستخدم يدوياً — عملية مالية آمنة وموثّقة بالكامل
// - يمنع الرصيد السالب رياضياً
// - يفرض سبباً مكتوباً لكل عملية (سجل تدقيق كامل)
// - يُنشئ سجل Transaction حقيقي (وليس تعديلاً صامتاً على الحقل مباشرة)
// - يُسجَّل في AdminLog بخطورة "warning" لسهولة المراجعة لاحقاً
// =====================================================
exports.adjustUserFunds = async (req, res) => {
  try {
    const { userId } = req.params;
    const { balanceChange = 0, coinsChange = 0, reason } = req.body;
    const { admin } = req;

    const balChange = parseFloat(balanceChange) || 0;
    const coinChange = parseInt(coinsChange) || 0;

    if (balChange === 0 && coinChange === 0) {
      return res.status(400).json({ success: false, message: 'يجب تحديد قيمة تغيير واحدة على الأقل' });
    }
    if (!reason || reason.trim().length < 3) {
      return res.status(400).json({ success: false, message: 'يجب كتابة سبب التعديل (3 أحرف على الأقل) لأغراض التوثيق' });
    }

    // 🛡️ إصلاح جذري (مراجعة أمنية — redteam-audit-1، البند #6 — نفس عائلة العلّة): كانت
    // user.balance += ...; user.save() عمليتين منفصلتين بعد قراءة سابقة للمستند — طلبا تعديل
    // متزامنان (مثلاً سحب يدوي مزدوج من لوحتين مفتوحتين) يمكن أن يتجاوزا فحص "لن يصبح سالباً"
    // معاً بالاعتماد على نفس القراءة القديمة، فيصل الرصيد/الكوينز لقيمة سالبة فعلياً. الحل:
    // شرط $gte الذري ضمن findOneAndUpdate نفسه (بالضبط نمط createWithdrawal السليم أصلاً
    // بهذا المشروع) — يستحيل تجاوز الشرط لطلبين متزامنين لأن القاعدة تُنفّذهما بالتتابع
    // الذري، + Transaction.create بنفس المعاملة (session) حتى لا يُسجَّل تعديل فعلي بلا سجل
    // محاسبي مطابق لو تعطّل أي شيء بالمنتصف
    const session = await mongoose.startSession();
    let user = null;
    try {
      await session.withTransaction(async () => {
        // ✅ دفتر الأستاذ (feat/wallet-ledger-v1): تعديل يدوي = قيود 'adjustment' (إدارية فقط،
        // بسبب موثَّق) — الكوينز السالبة تُخصَم بونص أولاً ثم مدفوع (نفس ترتيب الإنفاق المعتاد)،
        // الموجبة تُضاف كـcoins_paid (الافتراض المحايد لمنحة إدارية لا مصدر حقيقي محدَّد لها)
        const idemBase = new mongoose.Types.ObjectId();
        const entries = [];
        if (balChange !== 0) {
          entries.push({
            user: userId, wallet: 'usd_cents', delta: Math.round(balChange * 100), type: 'adjustment',
            refType: 'AdminAdjustment', refId: idemBase, idempotencyKey: `${idemBase}:balance`,
            meta: { reason: reason.trim(), admin: admin._id }
          });
        }
        try {
          if (coinChange < 0) {
            const { fromBonus, fromLucky, fromPaid } = await walletService.computeCoinSpendSplit(userId, -coinChange, session);
            if (fromBonus > 0) entries.push({ user: userId, wallet: 'coins_bonus', delta: -fromBonus, type: 'adjustment', refType: 'AdminAdjustment', refId: idemBase, idempotencyKey: `${idemBase}:coins-bonus`, meta: { reason: reason.trim(), admin: admin._id } });
            if (fromLucky > 0) entries.push({ user: userId, wallet: 'coins_lucky', delta: -fromLucky, type: 'adjustment', refType: 'AdminAdjustment', refId: idemBase, idempotencyKey: `${idemBase}:coins-lucky`, meta: { reason: reason.trim(), admin: admin._id } });
            if (fromPaid > 0) entries.push({ user: userId, wallet: 'coins_paid', delta: -fromPaid, type: 'adjustment', refType: 'AdminAdjustment', refId: idemBase, idempotencyKey: `${idemBase}:coins-paid`, meta: { reason: reason.trim(), admin: admin._id } });
          } else if (coinChange > 0) {
            entries.push({ user: userId, wallet: 'coins_paid', delta: coinChange, type: 'adjustment', refType: 'AdminAdjustment', refId: idemBase, idempotencyKey: `${idemBase}:coins-paid`, meta: { reason: reason.trim(), admin: admin._id } });
          }
          if (entries.length > 0) await walletService.post(entries, session);
        } catch (err) {
          if (err.code === 'INSUFFICIENT_FUNDS') {
            throw Object.assign(new Error('تعذّر تنفيذ التعديل'), { code: 'CLAIM_FAILED' });
          }
          throw err;
        }
        user = await User.findById(userId).select('coins balance socketId').session(session);
        if (!user) {
          throw Object.assign(new Error('تعذّر تنفيذ التعديل'), { code: 'CLAIM_FAILED' });
        }
        if (balChange !== 0) {
          await Transaction.create([{
            user: user._id,
            type: balChange > 0 ? 'deposit' : 'withdrawal',
            amount: Math.abs(balChange),
            currency: 'USD',
            status: 'completed',
            description: `تعديل يدوي من الإدارة: ${reason.trim()}`,
            processedBy: admin._id,
            processedAt: new Date()
          }], { session });
        }
      });
    } catch (txError) {
      if (txError.code === 'CLAIM_FAILED') {
        const exists = await User.exists({ _id: userId });
        if (!exists) return res.status(404).json({ success: false, message: 'المستخدم غير موجود' });
        return res.status(400).json({ success: false, message: 'الرصيد/الكوينز الحالي لا يكفي لتنفيذ هذا التعديل (سيصبح سالباً)' });
      }
      throw txError;
    } finally {
      await session.endSession();
    }

    await AdminLog.logAction({
      admin: admin._id,
      action: 'manual_transaction',
      targetUser: user._id,
      details: { balanceChange: balChange, coinsChange: coinChange, reason: reason.trim() },
      severity: 'warning',
      ipAddress: req.ip
    });

     const io = req.app.get('socketio');
    if (io && user.socketId) {
      io.to(user.socketId).emit('balanceUpdate', { newBalance: user.balance });
      io.to(user.socketId).emit('coinsUpdated', { newCoins: user.coins });
    }
    const { sendBotMessage } = require('../utils/botMessenger');
    const parts = [];
    if (balChange !== 0) parts.push(`${balChange > 0 ? '+' : ''}${balChange}$ على رصيدك`);
    if (coinChange !== 0) parts.push(`${coinChange > 0 ? '+' : ''}${coinChange} كوينز`);
    await sendBotMessage(io, user._id, `تم تعديل حسابك من قِبل الإدارة: ${parts.join(' و ')}\nالسبب: ${reason.trim()}`);

    res.json({
      success: true,
      message: 'تم تعديل رصيد المستخدم بنجاح',
      user: { balance: user.balance, coins: user.coins }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// =====================================================
// 🛡️ مراجعة ما قبل الدمج v2 (البند 2): ترحيل ×10 يفتح كل الهدايا القديمة غير المستبدَلة
// كـbeans_p (ألماس ترويجي — لا يصل للدولار أبداً، "بداية نظيفة" بقرار المالك). هذي الدالة
// هي المسار اليدوي الوحيد لتحويل جزء منها إلى beans_w (قابل للسحب نقداً) لحالات مستقبلية
// فردية موثَّقة (تسوية نزاع، تعويض مستخدم استلم هدايا حقيقية قبل الترحيل...) — إدارة فقط،
// بسبب مكتوب، وقيدا دفتر أستاذ 'adjustment' حقيقيان (لا تعديل صامت على الحقل مباشرة)
// =====================================================
exports.transferBeansToWithdrawable = async (req, res) => {
  try {
    const { userId } = req.params;
    const { amount, reason } = req.body;
    const { admin } = req;

    const transferAmount = parseInt(amount, 10);
    if (!Number.isInteger(transferAmount) || transferAmount <= 0) {
      return res.status(400).json({ success: false, message: 'المبلغ يجب أن يكون عدداً صحيحاً موجباً' });
    }
    if (!reason || reason.trim().length < 3) {
      return res.status(400).json({ success: false, message: 'يجب كتابة سبب التحويل (3 أحرف على الأقل) لأغراض التوثيق' });
    }

    // ✅ نفس نمط adjustUserFunds أعلاه بالضبط: حجز ذرّي عبر walletService.post (شرط $gte
    // داخل المعاملة نفسها) — لا قراءة-ثم-كتابة منفصلتين يمكن أن تتجاوزا الرصيد مع تزامن
    const idemBase = new mongoose.Types.ObjectId();
    const session = await mongoose.startSession();
    let user = null;
    try {
      await session.withTransaction(async () => {
        const entries = [
          { user: userId, wallet: 'beans_p', delta: -transferAmount, type: 'adjustment', refType: 'AdminAdjustment', refId: idemBase, idempotencyKey: `${idemBase}:debit-p`, meta: { reason: reason.trim(), admin: admin._id } },
          { user: userId, wallet: 'beans_w', delta: transferAmount, type: 'adjustment', refType: 'AdminAdjustment', refId: idemBase, idempotencyKey: `${idemBase}:credit-w`, meta: { reason: reason.trim(), admin: admin._id } }
        ];
        await walletService.post(entries, session);
        user = await User.findById(userId).select('socketId').session(session);
        if (!user) {
          throw Object.assign(new Error('تعذّر تنفيذ التحويل'), { code: 'CLAIM_FAILED' });
        }
      });
    } catch (txError) {
      if (txError.code === 'INSUFFICIENT_FUNDS') {
        return res.status(400).json({ success: false, message: 'رصيد الألماس الترويجي (beans_p) الحالي لا يكفي لهذا التحويل' });
      }
      if (txError.code === 'CLAIM_FAILED') {
        return res.status(404).json({ success: false, message: 'المستخدم غير موجود' });
      }
      throw txError;
    } finally {
      await session.endSession();
    }

    await AdminLog.logAction({
      admin: admin._id, action: 'transfer_beans_to_withdrawable', targetUser: user._id,
      details: { amount: transferAmount, reason: reason.trim() }, severity: 'warning', ipAddress: req.ip
    });

    const io = req.app.get('socketio');
    const { sendBotMessage } = require('../utils/botMessenger');
    await sendBotMessage(io, user._id, `تم تحويل ${transferAmount} من ألماسك الترويجي إلى ألماس قابل للسحب من قِبل الإدارة.\nالسبب: ${reason.trim()}`);

    res.json({ success: true, message: 'تم التحويل بنجاح' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// =====================================================
// ✅ طلبات الشحن (الإيداعات عبر Transaction)
// =====================================================
exports.getDeposits = async (req, res) => {
  try {
    const { status = 'pending', page = 1, limit = 50 } = req.query;
    const query = { type: 'deposit' };
    if (status !== 'all') query.status = status;

    const deposits = await Transaction.find(query)
      .populate('user', 'username profileImage customId')
      .sort('-createdAt')
      .limit(limit * 1)
      .skip((page - 1) * limit);

    const total = await Transaction.countDocuments(query);
    res.json({ success: true, deposits, totalPages: Math.ceil(total / limit), currentPage: parseInt(page) });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// =====================================================
// ✅ المعاملات المالية العامة (سجل شامل قابل للبحث والفلترة)
// =====================================================
exports.getAllTransactions = async (req, res) => {
  try {
    const { type = 'all', status = 'all', page = 1, limit = 50, search = '' } = req.query;
    const query = {};
    if (type !== 'all') query.type = type;
    if (status !== 'all') query.status = status;

    if (search) {
      // 🛡️ إصلاح جذري (مراجعة أمنية — redteam-audit-1، البند #11، Low): نفس العلّة بالضبط
      // بـgetUsers أعلى بهذا الملف — search كان يُستخدَم مباشرة بـ$regex بلا تعقيم
      const { safeSearchRegex } = require('../utils/queryHelpers');
      const searchRegex = safeSearchRegex(search, 100);
      if (searchRegex) {
        const matchedUsers = await User.find({
          $or: [
            { username: searchRegex },
            { customId: searchRegex }
          ]
        }).select('_id');
        query.user = { $in: matchedUsers.map(u => u._id) };
      }
    }

    const transactions = await Transaction.find(query)
      .populate('user', 'username profileImage customId')
      .populate('recipient', 'username')
      .sort('-createdAt')
      .limit(limit * 1)
      .skip((page - 1) * limit);

    const total = await Transaction.countDocuments(query);
    res.json({ success: true, transactions, totalPages: Math.ceil(total / limit), currentPage: parseInt(page) });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// =====================================================
// ✅ حذف هدية من المتجر
// =====================================================
exports.deleteGift = async (req, res) => {
  try {
    const { giftId } = req.params;
    const { admin } = req;

    const gift = await Gift.findByIdAndDelete(giftId);
    if (!gift) return res.status(404).json({ success: false, message: 'الهدية غير موجودة' });
    require('../utils/luckySendCache').invalidateGift(giftId);

    await AdminLog.logAction({
      admin: admin._id, action: 'delete_gift', details: { giftName: gift.name }, ipAddress: req.ip
    });

    // 🛡️ fix/round-buttons-gift-live-upload: نفس بثّ إبطال الكاش بـsaveGift أعلاه — حذف هدية
    // يُزيلها من الكتالوج تماماً كالتعطيل، تحتاج نفس التحديث الفوري للعملاء المفتوحين
    req.app.get('socketio')?.emit('gifts:changed', { version: Date.now() });

    res.json({ success: true, message: 'تم حذف الهدية بنجاح' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// =====================================================
// 🛡️ feat/gift-fx-and-cosmetics-base: إدارة عناصر الفقاعات/إعلانات الدخول (CosmeticItem) —
// نفس نمط إدارة الهدايا أعلاه بالضبط (get/save/delete عامة).
// 🛡️ feat/bubble-frames: frameFile/ornamentFile (رفع ملفات اختياري الآن — راجع CosmeticItem.js
// لحقلي frame/ornament الجديدين وisAllowedCosmeticAssetUrl/isValidHexColor للتحقّق الحاسم)
// =====================================================
exports.getCosmetics = async (req, res) => {
  try {
    // 🛡️ fix/bubble-frames-v2 (مراجعة): deletedAt:null — عنصر محذوف (حذف ناعم، راجع
    // deleteCosmetic) يختفي من قائمة لوحة التحكم فوراً؛ isActive:false (تعطيل عادي عبر نموذج
    // التعديل، لا حذف) يبقى ظاهراً بحدّه الأحمر كما كان دوماً — حالتان مختلفتان تماماً الآن
    const items = await CosmeticItem.find({ deletedAt: null }).sort('type sortOrder');
    res.json({ success: true, items });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 🛡️ hotfix/fix-cosmetic-admin-multipart: multer (cosmeticAssetUpload) يُسلِّم كل حقل غير
// ملف كسلسلة نصية بلا استثناء — durations لم تكن تُفكَّك من نصّها JSON إطلاقاً (فقط frame/
// ornament)، فيرفضها Mongoose كسلسلة نصية لحقل مصفوفة مضمَّنة (CastError حقيقي بالإنتاج).
// كما قد تصل الأرقام بأرقام هندية/فارسية (١٨،۱۸) من حقول إدخال بإعدادات عربية — Number()
// الإنجليزية تُعيدها NaN صامتاً. الدوال هنا تطبّع الأرقام ثم تحلّل JSON بأمان (بلا استثناء غير
// مُعالَج) قبل أي وصول لـMongoose
const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩', EXT_ARABIC_INDIC = '۰۱۲۳۴۵۶۷۸۹';
function normalizeDigits(v) {
  if (typeof v !== 'string') return v;
  return v
    .replace(/[٠-٩]/g, (d) => String(ARABIC_INDIC.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(EXT_ARABIC_INDIC.indexOf(d)))
    .replace(/[٫٬]/g, '.')
    .replace(/−/g, '-')
    .trim();
}
function toFiniteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  const n = Number(normalizeDigits(String(v ?? '')));
  return Number.isFinite(n) ? n : NaN;
}
function parseJsonField(raw) {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return undefined; }
}

// 🛡️ feat/bubble-frames: frame/ornament تصلان كحقلين JSON مُسلسَلين عبر multipart (نفس نمط
// بقية حقول الفقاعة النصّية)، لا كائنين مباشرين — express.urlencoded/json لا يُفكّكان JSON
// مضمَّناً بحقل نصّي من FormData. assertRealType هنا يبقى الفحص الحاسم على بايتات أي ملف
// مرفوع فعلاً قبل أي إرسال لـCloudinary؛ isAllowedCosmeticAssetUrl/isValidHexColor (مخطط
// Mongoose) يبقيان الحارس الحاسم على القيم النهائية المحفوظة بصرف النظر عن مصدرها (رفع ملف
// جديد، أو رابط موجود أُعيد إرساله كما هو عند تعديل لم يستبدل الصورة)
exports.saveCosmetic = async (req, res) => {
  try {
    const itemData = req.body;
    const { itemId } = req.params;
    const { admin } = req;

    // ✅ خطوة تفكيك واحدة قبل أي تحقّق — durations/frame/ornament قد تصل كسلاسل JSON
    // مُسلسَلة (multipart) أو كائنات/مصفوفات حقيقية مباشرة (JSON body بلا ملفات) معاً بلا تمييز
    if ('durations' in itemData) {
      const parsed = parseJsonField(itemData.durations);
      if (parsed === undefined) return res.status(400).json({ success: false, message: 'صيغة أسعار المتجر غير صالحة' });
      itemData.durations = parsed;
    }
    if (Array.isArray(itemData.durations)) {
      for (const d of itemData.durations) {
        const days = toFiniteNumber(d.days), price = toFiniteNumber(d.price);
        if (Number.isNaN(days) || Number.isNaN(price)) {
          return res.status(400).json({ success: false, message: 'قيمة مدة/سعر غير صالحة ضمن أسعار المتجر' });
        }
        d.days = days; d.price = price;
      }
    }
    if (typeof itemData.frame === 'string') {
      const parsed = parseJsonField(itemData.frame);
      if (parsed === undefined) return res.status(400).json({ success: false, message: 'صيغة بيانات الإطار غير صالحة' });
      itemData.frame = parsed;
    }
    if (typeof itemData.ornament === 'string') {
      const parsed = parseJsonField(itemData.ornament);
      if (parsed === undefined) return res.status(400).json({ success: false, message: 'صيغة بيانات الزخرفة غير صالحة' });
      itemData.ornament = parsed;
    }
    // ✅ أرقام هندية/فارسية محتملة داخل frame/ornament (مستدعٍ لا يمرّ بالعميل المُطبَّع، أو
    // عميل قديم مخبوء بالكاش) — تُطبَّع هنا أيضاً؛ NaN تبقى بلا قيمة (تُحذَف) فيُطبَّق افتراضي
    // المخطط بدل تخزين NaN فعلياً (راجع CosmeticItem.js: frame.slice.*/borderWidth/padY/padX)
    if (itemData.frame && typeof itemData.frame === 'object') {
      if (itemData.frame.slice && typeof itemData.frame.slice === 'object') {
        ['top', 'right', 'bottom', 'left'].forEach((k) => {
          if (itemData.frame.slice[k] === undefined) return;
          const n = toFiniteNumber(itemData.frame.slice[k]);
          if (Number.isNaN(n)) delete itemData.frame.slice[k]; else itemData.frame.slice[k] = n;
        });
      }
      ['borderWidth', 'padY', 'padX', 'scale', 'minWidth'].forEach((k) => {
        if (itemData.frame[k] === undefined || itemData.frame[k] === null || itemData.frame[k] === '') return;
        const n = toFiniteNumber(itemData.frame[k]);
        if (Number.isNaN(n)) delete itemData.frame[k]; else itemData.frame[k] = n;
      });
      // ✅ feat/bubble-frames-v2: pad{top,right,bottom,left} — نفس تطبيع الأرقام الهندية، نفس
      // "NaN لا تُخزَّن أبداً" (حذف المفتاح بدل قيمة فاسدة، يسقط لصفر افتراضياً بالعميل وقت الرسم)
      if (itemData.frame.pad && typeof itemData.frame.pad === 'object') {
        ['top', 'right', 'bottom', 'left'].forEach((k) => {
          if (itemData.frame.pad[k] === undefined) return;
          const n = toFiniteNumber(itemData.frame.pad[k]);
          if (Number.isNaN(n)) delete itemData.frame.pad[k]; else itemData.frame.pad[k] = n;
        });
      }
      // ✅ feat/chat-bubble-layout: outset{top,right,bottom,left} — نفس تطبيع pad أعلاه بالضبط
      if (itemData.frame.outset && typeof itemData.frame.outset === 'object') {
        ['top', 'right', 'bottom', 'left'].forEach((k) => {
          if (itemData.frame.outset[k] === undefined) return;
          const n = toFiniteNumber(itemData.frame.outset[k]);
          if (Number.isNaN(n)) delete itemData.frame.outset[k]; else itemData.frame.outset[k] = n;
        });
      }
    }
    if (itemData.ornament && typeof itemData.ornament === 'object') {
      ['width', 'height', 'offsetX', 'offsetY'].forEach((k) => {
        if (itemData.ornament[k] === undefined) return;
        const n = toFiniteNumber(itemData.ornament[k]);
        if (Number.isNaN(n)) delete itemData.ornament[k]; else itemData.ornament[k] = n;
      });
    }
    // ✅ حقول مستوية (لا JSON) بنفس مشكلة الأرقام الهندية — reserveTop لها افتراضي معقول
    // (تُحذَف عند NaN)؛ fanClubTierLevel تبقى null صريحة بدل NaN لو فارغة/غير صالحة
    if (itemData.reserveTop !== undefined) {
      const n = toFiniteNumber(itemData.reserveTop);
      if (Number.isNaN(n)) delete itemData.reserveTop; else itemData.reserveTop = n;
    }
    if (itemData.sortOrder !== undefined) {
      const n = toFiniteNumber(itemData.sortOrder);
      itemData.sortOrder = Number.isNaN(n) ? 0 : n;
    }
    if (itemData.fanClubTierLevel !== undefined) {
      if (itemData.fanClubTierLevel === null || itemData.fanClubTierLevel === '') {
        itemData.fanClubTierLevel = null;
      } else {
        const n = toFiniteNumber(itemData.fanClubTierLevel);
        itemData.fanClubTierLevel = Number.isNaN(n) ? null : n;
      }
    }
    if (typeof itemData.isActive === 'string') {
      itemData.isActive = itemData.isActive === 'true' || itemData.isActive === 'on' || itemData.isActive === '1';
    }
    // ✅ feat/entrance-styles: نفس تطبيع isActive أعلاه — videoAlpha قد تصل سلسلة نصية بمسار
    // multipart (رفع فيديو)؛ style الفارغة ('' من select بلا اختيار) تُصبح null صريحة (enum
    // Mongoose يرفض '' لكنه يقبل null) لا تبقى سلسلة فاسدة تُسقِط الحفظ كاملاً بخطأ تحقّق
    if (typeof itemData.videoAlpha === 'string') {
      itemData.videoAlpha = itemData.videoAlpha === 'true' || itemData.videoAlpha === 'on' || itemData.videoAlpha === '1';
    }
    if (itemData.style === '') itemData.style = null;

    const frameFile = req.files?.frameFile?.[0];
    const ornamentFile = req.files?.ornamentFile?.[0];
    if (frameFile || ornamentFile) {
      try {
        const { assertRealType, uploadCosmeticAsset } = require('../utils/cloudinary');
        if (frameFile) {
          assertRealType(frameFile.buffer, ['image/png', 'image/gif', 'image/webp']);
          const uploaded = await uploadCosmeticAsset(frameFile.buffer);
          itemData.frame = { ...(itemData.frame || {}), url: uploaded.secure_url };
        }
        if (ornamentFile) {
          assertRealType(ornamentFile.buffer, ['image/png', 'image/gif', 'image/webp']);
          const uploaded = await uploadCosmeticAsset(ornamentFile.buffer);
          itemData.ornament = { ...(itemData.ornament || {}), url: uploaded.secure_url };
        }
      } catch (typeErr) {
        return res.status(400).json({ success: false, message: typeErr.message || 'تعذّر معالجة صورة الفقاعة' });
      }
    }
    // ✅ لا فائدة من كائن frame/ornament بلا رابط صورة فعلي (لا ملف جديد ولا رابط قائم أُعيد
    // إرساله) — حذفه هنا يُبقي الفقاعة بمسارها الحالي (CSS فقط) بدل حفظ كائن إطار فارغ بلا معنى
    if (itemData.frame && !itemData.frame.url) delete itemData.frame;
    if (itemData.ornament && !itemData.ornament.url) delete itemData.ornament;

    let item;
    if (itemId) {
      item = await CosmeticItem.findByIdAndUpdate(itemId, itemData, { new: true, runValidators: true });
    } else {
      item = new CosmeticItem(itemData);
      await item.save();
    }

    await AdminLog.create({
      admin: admin._id,
      action: itemId ? 'update_cosmetic' : 'create_cosmetic',
      details: itemData,
      ipAddress: req.ip
    });

    // 🛡️ feat/bubble-frames: نفس نمط gifts:changed أعلاه — عميل الدردشة (roomChatBubbleFrameConfigs
    // بـapp.js) يحمل خريطة frame/ornament بالذاكرة؛ تعديل/حذف أي عنصر فقاعة يحتاج إبطالها فوراً
    req.app.get('socketio')?.emit('cosmetics:changed', { version: Date.now() });
    // ✅ feat/entrance-styles: نفس الإبطال الفوري لخريطة cssClass→style الخادمية (getEntranceStyleMap)
    if (item && item.type === 'entrance') require('./cosmeticController').invalidateEntranceStyleCache();

    res.json({ success: true, message: itemId ? 'تم تحديث العنصر' : 'تم إنشاء العنصر', item });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 🛡️ fix/bubble-frames-v2 (مراجعة): حذف ناعم لا حقيقي — raw حذف المستند (findByIdAndDelete
// السابقة) كان يمحو frame.url/ornament.url نهائياً فوراً لكل مستخدم يملك هذا العنصر فعلياً،
// فتختفي فقاعته المُؤطَّرة من الدردشة فوراً رغم أنه دفع لها ولم تنتهِ صلاحيتها بعد — يخالف
// "المالك يحتفظ بما اشتراه حتى الانتهاء" صراحة. isActive:false أيضاً هنا (لا deletedAt وحده)
// يمنعه من الظهور بأي كتالوج شراء جديد؛ deletedAt وحده هو فلتر الظهور بقائمة لوحة التحكم/المتجر
// (راجع getCosmetics/getShop)، بينما getBubbleFrames (رسم الدردشة) لا يتحقق من أيّهما إطلاقاً
exports.deleteCosmetic = async (req, res) => {
  try {
    const { itemId } = req.params;
    const { admin } = req;

    const item = await CosmeticItem.findByIdAndUpdate(itemId, { deletedAt: new Date(), isActive: false }, { new: true });
    if (!item) return res.status(404).json({ success: false, message: 'العنصر غير موجود' });

    await AdminLog.logAction({
      admin: admin._id, action: 'delete_cosmetic', details: { itemName: item.name, type: item.type }, ipAddress: req.ip
    });

    req.app.get('socketio')?.emit('cosmetics:changed', { version: Date.now() });

    res.json({ success: true, message: 'تم حذف العنصر بنجاح' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// =====================================================
// ✅ إدارة البلاغات (Reports)
// =====================================================
exports.getReports = async (req, res) => {
  try {
    const Report = require('../models/Report');
    const { status = 'pending', page = 1, limit = 50 } = req.query;
    const query = {};
    if (status !== 'all') query.status = status;

    const reports = await Report.find(query)
      .populate('reporter', 'username profileImage customId')
      .populate('reportedUser', 'username profileImage customId isBanned')
      .sort('-priority -createdAt')
      .limit(limit * 1)
      .skip((page - 1) * limit);

    const total = await Report.countDocuments(query);
    res.json({ success: true, reports, totalPages: Math.ceil(total / limit), currentPage: parseInt(page) });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.resolveReport = async (req, res) => {
  try {
    const Report = require('../models/Report');
    const { reportId } = req.params;
    const { status, action, notes, duration } = req.body; // duration بالأيام؛ null = حظر دائم
    const { admin } = req;

    const report = await Report.findById(reportId);
    if (!report) return res.status(404).json({ success: false, message: 'البلاغ غير موجود' });

    report.status = status || 'resolved';
    if (action) {
      report.resolution = {
        action, duration: duration || undefined, notes: (notes || '').trim(),
        resolvedBy: admin._id, resolvedAt: new Date()
      };
    }
    await report.save();

    if (action === 'ban' && report.reportedUser) {
      const user = await User.findById(report.reportedUser);
      if (user && !user.isBanned && !user.isAdmin) {
        user.isBanned = true;
        user.banReason = (notes || '').trim() || 'مخالفة إثر بلاغ مستخدم';
        user.banExpires = duration ? new Date(Date.now() + parseInt(duration) * 24 * 60 * 60 * 1000) : null;
        await user.save();

        const io = req.app.get('socketio');
        if (io && user.socketId) {
          io.to(user.socketId).emit('account-banned', { reason: user.banReason, banExpires: user.banExpires, isPermanent: !user.banExpires });
          // 🛡️ إصلاح جذري (مراجعة أمنية — البند #1) — راجع تعليق banUser أعلاه لنفس السبب بالضبط
          require('../services/socketService').forceDisconnectUserSocket(io, user.socketId);
        }
        await AdminLog.logAction({
          admin: admin._id, action: 'ban_user', targetUser: user._id,
          details: { reason: user.banReason, duration, source: 'report_resolution' }, severity: 'warning', ipAddress: req.ip
        });
      }
        } else if (action === 'warning' && report.reportedUser) {
      const { sendBotMessage } = require('../utils/botMessenger');
      await sendBotMessage(req.app.get('socketio'), report.reportedUser, `⚠️ تحذير من الإدارة: ${(notes || '').trim() || 'يرجى الالتزام بقواعد المنصة'}`);
    }

    await AdminLog.logAction({
      admin: admin._id, action: 'update_settings', targetEntity: 'user', targetUser: report.reportedUser,
      details: { type: 'report_resolution', reportId, status: report.status, action }, ipAddress: req.ip
    });

    res.json({ success: true, message: 'تم تحديث البلاغ بنجاح', report });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// =====================================================
// ✅ قسم "التحقيق والمراجعة": يجلب كل محادثات المُبلَّغ عنه
// للمراجعة اليدوية قبل اتخاذ القرار — يتجاوز عمداً حالات
// الحذف/الإخفاء الظاهرة للمستخدم العادي (صلاحية إشرافية)
// =====================================================
exports.getUserInvestigation = async (req, res) => {
  try {
    const { userId } = req.params;
    const Report = require('../models/Report');
    const PrivateChat = require('../models/PrivateChat');
    const PrivateMessage = require('../models/PrivateMessage');
    const Message = require('../models/Message');

    const targetUser = await User.findById(userId).select('username profileImage customId isBanned banReason createdAt');
    if (!targetUser) return res.status(404).json({ success: false, message: 'المستخدم غير موجود' });

    const chats = await PrivateChat.find({ participants: userId })
      .populate('participants', 'username profileImage customId')
      .sort('-lastMessageAt')
      .limit(30);

    const chatsWithMessages = await Promise.all(chats.map(async (chat) => {
      const messages = await PrivateMessage.find({ chatId: chat.chatId })
        .sort('-createdAt').limit(100)
        .populate('sender', 'username profileImage').lean();
      return {
        chatId: chat.chatId,
        otherParticipant: chat.participants.find(p => p._id.toString() !== userId.toString()),
        messages: messages.reverse()
      };
    }));

    // ✅ جديد: آخر 10 رسائل من الشات العام لهذا المستخدم — تُعرض في تبويب منفصل بالتحقيق
    const publicMessages = await Message.find({ sender: userId })
      .sort('-createdAt').limit(10)
      .populate('sender', 'username profileImage').lean();

    const relatedReports = await Report.find({ reportedUser: userId })
      .sort('-createdAt').limit(20).populate('reporter', 'username profileImage');

    res.json({
      success: true, targetUser, chats: chatsWithMessages,
      publicMessages: publicMessages.reverse(), relatedReports
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};



exports.getSupportTickets = async (req, res) => {
  try {
    const SupportTicket = require('../models/SupportTicket');
    const { status = 'pending', type = 'all', page = 1, limit = 50 } = req.query;
    const query = {};
    if (status !== 'all') query.status = status;
    if (type !== 'all') query.type = type;

    const tickets = await SupportTicket.find(query)
      .populate('user', 'username profileImage customId isBanned')
      .sort('-createdAt').limit(limit * 1).skip((page - 1) * limit);
    const total = await SupportTicket.countDocuments(query);
    res.json({ success: true, tickets, totalPages: Math.ceil(total / limit), currentPage: parseInt(page) });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
};

exports.resolveSupportTicket = async (req, res) => {
  try {
    const SupportTicket = require('../models/SupportTicket');
    const { ticketId } = req.params;
    const { adminReply, status, unbanUser: shouldUnban } = req.body;
    const { admin } = req;

    const ticket = await SupportTicket.findById(ticketId);
    if (!ticket) return res.status(404).json({ success: false, message: 'التذكرة غير موجودة' });

    ticket.status = status || 'resolved';
    ticket.adminReply = (adminReply || '').trim();
    ticket.resolvedBy = admin._id;
    ticket.resolvedAt = new Date();
    await ticket.save();

    if (shouldUnban && ticket.type === 'ban_appeal') {
      const user = await User.findById(ticket.user);
      if (user && user.isBanned) {
        user.isBanned = false; user.banReason = null; user.banExpires = null;
        await user.save();
        await AdminLog.logAction({ admin: admin._id, action: 'unban_user', targetUser: user._id, details: { source: 'ban_appeal_ticket' }, ipAddress: req.ip });
      }
    }

        const io = req.app.get('socketio');
    const { sendBotMessage } = require('../utils/botMessenger');
    await sendBotMessage(io, ticket.user, `رد فريق الدعم على طلبك "${ticket.subject}":\n${ticket.adminReply || 'تمت مراجعة طلبك'}`);

    res.json({ success: true, message: 'تم تحديث التذكرة', ticket });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
};

// =====================================================
// ✅ إدارة مكتبة الموسيقى المشتركة للغرف الصوتية — منسَّقة بالكامل من لوحة التحكم
// (لا رفع ولا إضافة مباشرة من المضيفين — راجع Suggestion لاقتراحات الأغاني الواردة منهم)
// =====================================================
exports.getMusicTracks = async (req, res) => {
  try {
    const MusicTrack = require('../models/MusicTrack');
    const { q, page = 1, limit = 30 } = req.query;
    const query = {};
    if (q && q.trim()) {
      const safe = q.trim().slice(0, 50).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.$or = [{ title: { $regex: safe, $options: 'i' } }, { artist: { $regex: safe, $options: 'i' } }];
    }
    const tracks = await MusicTrack.find(query).sort('-createdAt').limit(limit * 1).skip((page - 1) * limit);
    const total = await MusicTrack.countDocuments(query);
    res.json({ success: true, tracks, totalPages: Math.ceil(total / limit), currentPage: parseInt(page) });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
};

exports.saveMusicTrack = async (req, res) => {
  try {
    const MusicTrack = require('../models/MusicTrack');
    const { admin } = req;
    const { title, artist, url, coverImage, category } = req.body;

    const cleanTitle = String(title || '').trim();
    const cleanUrl = String(url || '').trim();
    if (!cleanTitle || cleanTitle.length > 80) {
      return res.status(400).json({ success: false, message: 'عنوان الأغنية مطلوب (حتى 80 حرفاً)' });
    }
    if (!cleanUrl || !/^https?:\/\//.test(cleanUrl)) {
      return res.status(400).json({ success: false, message: 'رابط ملف صوتي صالح (http/https) مطلوب' });
    }

    const track = await MusicTrack.create({
      title: cleanTitle,
      artist: String(artist || '').trim().slice(0, 60),
      url: cleanUrl,
      coverImage: coverImage || null,
      category: String(category || 'عام').trim().slice(0, 30),
      addedBy: admin._id
    });

    await AdminLog.logAction({ admin: admin._id, action: 'add_music_track', details: { title: cleanTitle }, ipAddress: req.ip });

    res.status(201).json({ success: true, message: 'تمت إضافة الأغنية للمكتبة المشتركة', track });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
};

exports.deleteMusicTrack = async (req, res) => {
  try {
    const MusicTrack = require('../models/MusicTrack');
    const { admin } = req;
    const track = await MusicTrack.findByIdAndDelete(req.params.trackId);
    if (!track) return res.status(404).json({ success: false, message: 'الأغنية غير موجودة' });

    await AdminLog.logAction({ admin: admin._id, action: 'delete_music_track', details: { title: track.title }, ipAddress: req.ip });

    res.json({ success: true, message: 'تم حذف الأغنية من المكتبة' });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
};

// =====================================================
// ✅ صندوق الاقتراحات/الملاحظات العام (اقتراحات أغاني + أي ملاحظة أخرى من المستخدمين)
// =====================================================
exports.getSuggestions = async (req, res) => {
  try {
    const Suggestion = require('../models/Suggestion');
    const { status = 'pending', type = 'all', page = 1, limit = 50 } = req.query;
    const query = {};
    if (status !== 'all') query.status = status;
    if (type !== 'all') query.type = type;

    const suggestions = await Suggestion.find(query)
      .populate('submittedBy', 'username profileImage customId')
      .sort('-createdAt').limit(limit * 1).skip((page - 1) * limit);
    const total = await Suggestion.countDocuments(query);
    res.json({ success: true, suggestions, totalPages: Math.ceil(total / limit), currentPage: parseInt(page) });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
};

exports.resolveSuggestion = async (req, res) => {
  try {
    const Suggestion = require('../models/Suggestion');
    const { suggestionId } = req.params;
    const { status, adminNote } = req.body;
    const { admin } = req;

    const suggestion = await Suggestion.findById(suggestionId);
    if (!suggestion) return res.status(404).json({ success: false, message: 'الاقتراح غير موجود' });

    suggestion.status = ['reviewed', 'dismissed'].includes(status) ? status : 'reviewed';
    suggestion.adminNote = String(adminNote || '').trim().slice(0, 300);
    suggestion.resolvedBy = admin._id;
    suggestion.resolvedAt = new Date();
    await suggestion.save();

    res.json({ success: true, message: 'تم تحديث الاقتراح', suggestion });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
};

// ✅ feat/live-hours-host-center: جدول بسيط للمراجعة قبل PR التوزيع — كل مضيف له ساعات مؤهّلة
// هذا الأسبوع (HostDailyStat) و/أو صف HostWeeklyStat (ألماس)، مرتَّباً بساعات التأهيل تنازلياً.
// 🛡️ مراجعة #155: الساعات من HostDailyStat مباشرة (مصدر الحقيقة الوحيد، راجع تعليق النموذج) —
// لم تُعد HostWeeklyStat تحمل حقل ساعات إطلاقاً. اتحاد المضيفين من كلا المصدرين معاً (ساعات
// بلا ألماس هذا الأسبوع، أو ألماس بلا ساعات مؤهّلة) كي لا يختفي أحدهما من الجدول
// 🛡️ مراجعة #154 (بند 4): beansW/beansP هنا عدّاد تقريبي سريع (راجع تعليق HostWeeklyStat.js
// الكامل) — يكفي لفحص سريع، لكن أي PR توزيع فعلي يجب أن يُعيد حساب الألماس من LedgerEntry
// مباشرة لنفس الأسبوع (نفس استعلام aggregateReceivedBeans بـvoiceRoomController.js)، لا أن
// يثق بهذا العدّاد — يُحدَّث بعد التزام معاملة الهدية لا ضمنها فقد ينحرف عن الدفتر الحقيقي
exports.getHostPoolThisWeek = async (req, res) => {
  try {
    const HostWeeklyStat = require('../models/HostWeeklyStat');
    const HostDailyStat = require('../models/HostDailyStat');
    const User = require('../models/User');
    const SystemSettings = require('../models/SystemSettings');
    const { getCurrentWeekBounds } = require('../utils/poolWeek');
    const { weekStart, weekEnd } = getCurrentWeekBounds();
    const [settings, hoursRows, beansRows] = await Promise.all([
      SystemSettings.getSettings(),
      HostDailyStat.aggregate([
        { $match: { day: { $gte: weekStart, $lte: weekEnd } } },
        { $group: { _id: '$host', qualifiedSeconds: { $sum: '$qualifiedSeconds' } } }
      ]),
      HostWeeklyStat.find({ weekStart }).select('host beansW beansP').lean()
    ]);
    const hoursByHost = new Map(hoursRows.map(r => [r._id.toString(), r.qualifiedSeconds]));
    const beansByHost = new Map(beansRows.map(r => [r.host.toString(), { beansW: r.beansW || 0, beansP: r.beansP || 0 }]));
    const hostIds = [...new Set([...hoursByHost.keys(), ...beansByHost.keys()])];
    const hostDocs = await User.find({ _id: { $in: hostIds } }).select('username customId profileImage').lean();
    const hostById = new Map(hostDocs.map(h => [h._id.toString(), h]));

    const data = hostIds.map(id => {
      const qualifiedSeconds = hoursByHost.get(id) || 0;
      const beans = beansByHost.get(id) || { beansW: 0, beansP: 0 };
      const beansTotal = beans.beansW + beans.beansP;
      const h = hostById.get(id);
      return {
        host: h ? { id: h._id, username: h.username, customId: h.customId, profileImage: h.profileImage } : null,
        qualifiedHours: Math.round((qualifiedSeconds / 3600) * 100) / 100,
        beansW: beans.beansW,
        beansP: beans.beansP,
        beansTotal,
        qualified: qualifiedSeconds >= settings.poolMinHours * 3600 && beansTotal >= settings.poolMinBeans,
        _sortSeconds: qualifiedSeconds
      };
    }).sort((a, b) => b._sortSeconds - a._sortSeconds)
      .map(({ _sortSeconds, ...rest }) => rest);

    res.json({
      success: true,
      weekStart, weekEnd,
      thresholds: { poolMinHours: settings.poolMinHours, poolMinBeans: settings.poolMinBeans },
      hosts: data
    });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
};

// =====================================================
// ✅ feat/daily-checkin: إعدادات هدايا الدخول اليومي — مستند واحد (singleton)، نفس نمط
// updateSystemSettings أعلاه (findOneAndUpdate بـrunValidators، لا قراءة ثم حفظ) لكن يستبدل
// defaultCycle/campaigns/specialDays كاملة دفعة واحدة (الأدمن يرسل المصفوفات الثلاث كما هي
// بعد تعديلها بالواجهة، لا تعديل جزئي عنصر بعنصر من الخادم)
// =====================================================
exports.getCheckinConfig = async (req, res) => {
  try {
    const DailyCheckinConfig = require('../models/DailyCheckinConfig');
    const config = await DailyCheckinConfig.getOrCreateConfig();
    res.json({ success: true, config });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.saveCheckinConfig = async (req, res) => {
  try {
    const DailyCheckinConfig = require('../models/DailyCheckinConfig');
    const { validateCheckinRewardCaps } = require('../utils/dailyCheckinRewards');
    const { admin } = req;
    const updates = {};
    if (req.body.defaultCycle !== undefined) updates.defaultCycle = req.body.defaultCycle;
    if (req.body.campaigns !== undefined) updates.campaigns = req.body.campaigns;
    if (req.body.specialDays !== undefined) updates.specialDays = req.body.specialDays;
    if (req.body.popupReappearMinutes !== undefined) updates.popupReappearMinutes = req.body.popupReappearMinutes;

    // 🛡️ مراجعة PR: سقف أمان على الكوينز — مكافأة واحدة ≤ 200، ومجموع كوينز كل خطة 7 أيام
    // (الجدول الافتراضي، أو كل حملة بمفردها) ≤ 1000. يُرفَض الحفظ بالكامل برسالة عربية واضحة
    // قبل أي findOneAndUpdate — لا حفظ جزئي متجاوز للسقف إطلاقاً
    const capError = validateCheckinRewardCaps(updates);
    if (capError) {
      return res.status(400).json({ success: false, message: capError });
    }

    const config = await DailyCheckinConfig.findOneAndUpdate(
      { singleton: 'singleton' }, updates, { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );

    await AdminLog.logAction({
      admin: admin._id, action: 'update_checkin_config', details: { fields: Object.keys(updates) }, ipAddress: req.ip
    });

    res.json({ success: true, message: 'تم حفظ إعدادات الدخول اليومي بنجاح', config });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};
