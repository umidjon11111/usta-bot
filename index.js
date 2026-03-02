"use strict";

require("dotenv").config();

const TelegramBot = require("node-telegram-bot-api");
const mongoose = require("mongoose");
const User = require("./models/User");

// ─── Environment ─────────────────────────────────────────────────────────────

const { BOT_TOKEN, MONGO_URI, ADMIN_ID } = process.env;

if (!BOT_TOKEN || !MONGO_URI || !ADMIN_ID) {
  console.error(
    "[XATO] Muhit o'zgaruvchilari to'liq emas: BOT_TOKEN, MONGO_URI, ADMIN_ID",
  );
  process.exit(1);
}

const ADMIN_TELEGRAM_ID = parseInt(ADMIN_ID, 10);

// ─── MongoDB ──────────────────────────────────────────────────────────────────

mongoose
  .connect(MONGO_URI)
  .then(() => console.log("[MongoDB] Muvaffaqiyatli ulandi"))
  .catch((err) => {
    console.error("[MongoDB] Ulanish muvaffaqiyatsiz:", err.message);
    process.exit(1);
  });

mongoose.connection.on("disconnected", () => {
  console.warn("[MongoDB] Uzildi. Qayta ulanishga urinilmoqda...");
});

mongoose.connection.on("reconnected", () => {
  console.log("[MongoDB] Qayta ulandi");
});

// ─── Bot ──────────────────────────────────────────────────────────────────────

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

/**
 * Har bir admin uchun alohida holat.
 * Mumkin bo'lgan holatlar: 'waiting_forward' | 'waiting_broadcast' | null
 * @type {Map<number, string>}
 */
const adminState = new Map();

// ─── Yordamchi funksiyalar ────────────────────────────────────────────────────

/**
 * Berilgan Telegram ID admin ekanligini tekshiradi.
 * @param {number} id
 */
const isAdmin = (id) => id === ADMIN_TELEGRAM_ID;

/**
 * Berilgan Telegram ID ma'qullangan foydalanuvchi yoki admin ekanligini tekshiradi.
 * @param {number} id
 */
const isApprovedUser = async (id) => {
  if (isAdmin(id)) return true;
  const user = await User.findOne({ telegramId: id }).lean();
  return user !== null;
};

/**
 * Xatoliklarni yutib, xavfsiz tarzda xabar yuboradi.
 * @param {number} chatId
 * @param {string} text
 * @param {object} [options]
 */
const safeSend = async (chatId, text, options = {}) => {
  try {
    await bot.sendMessage(chatId, text, options);
    return true;
  } catch (err) {
    console.warn(`[Bot] ${chatId} ga xabar yuborib bo'lmadi: ${err.message}`);
    return false;
  }
};

// ─── /start ───────────────────────────────────────────────────────────────────

bot.onText(/\/start/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  try {
    const approved = await isApprovedUser(userId);

    if (!approved) {
      await safeSend(chatId, "⛔ Sizga bu botdan foydalanishga ruxsat yo'q.");
      console.log(
        `[/start] Foydalanuvchi ${userId} ruxsatsiz kirmoqchi bo'ldi`,
      );
      return;
    }

    await safeSend(
      chatId,
      "👋 Xush kelibsiz! Siz botdan foydalanishingiz mumkin.",
    );
    console.log(`[/start] Foydalanuvchi ${userId} botni ishga tushirdi`);
  } catch (err) {
    console.error(
      `[/start] Foydalanuvchi ${userId} uchun xatolik:`,
      err.message,
    );
    await safeSend(
      chatId,
      "❌ Ichki xatolik yuz berdi. Iltimos, keyinroq urinib ko'ring.",
    );
  }
});

// ─── /admin ───────────────────────────────────────────────────────────────────

bot.onText(/\/admin/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!isAdmin(userId)) {
    await safeSend(
      chatId,
      "⛔ Bu buyruq faqat administrator uchun mo'ljallangan.",
    );
    return;
  }

  adminState.set(userId, "waiting_forward");
  await safeSend(
    chatId,
    "📩 Qo'shmoqchi bo'lgan foydalanuvchidan xabarni forward qiling.",
  );
  console.log(`[/admin] Admin ${userId} foydalanuvchi qo'shish rejimiga o'tdi`);
});

// ─── /broadcast ───────────────────────────────────────────────────────────────

bot.onText(/\/broadcast/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!isAdmin(userId)) {
    await safeSend(
      chatId,
      "⛔ Bu buyruq faqat administrator uchun mo'ljallangan.",
    );
    return;
  }

  adminState.set(userId, "waiting_broadcast");
  await safeSend(
    chatId,
    "📢 Barcha foydalanuvchilarga yuboriladigan xabarni yozing.",
  );
  console.log(`[/broadcast] Admin ${userId} tarqatish rejimiga o'tdi`);
});

// ─── Umumiy xabar ishlovchisi ─────────────────────────────────────────────────

bot.on("message", async (msg) => {
  // Buyruqlarni o'tkazib yuborish — onText yuqorida ishlov beradi
  if (msg.text && msg.text.startsWith("/")) return;

  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!isAdmin(userId)) return; // Admin bo'lmagan foydalanuvchilar e'tiborga olinmaydi

  const currentState = adminState.get(userId);

  // ── Qo'lda ID kiritish rejimi (maxfiylik yoqilgan userlar uchun) ─────────────
  if (currentState === "waiting_manual_id") {
    const inputId = parseInt(msg.text?.trim(), 10);

    if (!msg.text || isNaN(inputId) || inputId <= 0) {
      await safeSend(
        chatId,
        "⚠️ Noto'g'ri format. Iltimos, faqat raqamdan iborat Telegram ID yuboring.\n\nMisol: <code>123456789</code>",
        { parse_mode: "HTML" },
      );
      return;
    }

    try {
      await User.create({
        telegramId: inputId,
        username: null,
        firstName: null,
      });
      adminState.delete(userId);
      await safeSend(
        chatId,
        `✅ Foydalanuvchi ID: <code>${inputId}</code> muvaffaqiyatli qo'shildi.\n\n<i>Eslatma: Username va ismi mavjud emas (qo'lda qo'shildi).</i>`,
        { parse_mode: "HTML" },
      );
      console.log(`[/admin] Foydalanuvchi ${inputId} qo'lda qo'shildi`);
    } catch (err) {
      if (err.code === 11000) {
        adminState.delete(userId);
        await safeSend(
          chatId,
          `ℹ️ Foydalanuvchi <code>${inputId}</code> allaqachon ro'yxatda mavjud.`,
          { parse_mode: "HTML" },
        );
        console.log(
          `[/admin] Takror — foydalanuvchi ${inputId} allaqachon bor`,
        );
      } else {
        console.error(
          `[/admin] Qo'lda qo'shishda xatolik (${inputId}):`,
          err.message,
        );
        await safeSend(
          chatId,
          "❌ Ma'lumotlar bazasi xatoligi. Iltimos, qayta urinib ko'ring.",
        );
      }
    }
    return;
  }

  // ── Forward qilingan xabarni qayta ishlash (foydalanuvchi qo'shish rejimi) ──
  if (currentState === "waiting_forward") {
    if (!msg.forward_from && !msg.forward_sender_name) {
      await safeSend(
        chatId,
        "⚠️ Iltimos, maqsadli foydalanuvchidan xabarni forward qiling.",
      );
      return;
    }

    if (!msg.forward_from) {
      // Foydalanuvchining maxfiylik sozlamalari tufayli forward_from mavjud emas
      adminState.set(userId, "waiting_manual_id");
      await safeSend(
        chatId,
        "⚠️ Bu foydalanuvchining maxfiylik sozlamalari yoqilgan — ID avtomatik olib bo'lmadi.\n\n👇 Foydalanuvchidan Telegram ID sini so'rang va bu yerga yuboring:\n\n<i>ID ni bilish uchun foydalanuvchi @userinfobot ga /start yozsa — o'z ID sini ko'radi.</i>",
        { parse_mode: "HTML" },
      );
      console.warn(
        "[/admin] Maxfiylik yoqilgan — qo'lda ID kiritish rejimiga o'tildi",
      );
      return;
    }

    const targetId = msg.forward_from.id;
    const targetUsername = msg.forward_from.username || null;
    const targetFirstName = msg.forward_from.first_name || null;

    try {
      await User.create({
        telegramId: targetId,
        username: targetUsername,
        firstName: targetFirstName,
      });
      adminState.delete(userId);

      const displayName = targetUsername
        ? `@${targetUsername}`
        : `<b>${targetFirstName}</b>`;

      await safeSend(
        chatId,
        `✅ Foydalanuvchi ${displayName} (ID: <code>${targetId}</code>) muvaffaqiyatli qo'shildi.`,
        { parse_mode: "HTML" },
      );
      console.log(`[/admin] Foydalanuvchi ${targetId} ro'yxatga qo'shildi`);
    } catch (err) {
      if (err.code === 11000) {
        // Takroriy kalit — foydalanuvchi allaqachon mavjud
        adminState.delete(userId);
        await safeSend(
          chatId,
          `ℹ️ Foydalanuvchi <code>${targetId}</code> allaqachon ro'yxatda mavjud.`,
          { parse_mode: "HTML" },
        );
        console.log(
          `[/admin] Takror — foydalanuvchi ${targetId} allaqachon bor`,
        );
      } else {
        console.error(
          `[/admin] ${targetId} ni qo'shishda ma'lumotlar bazasi xatoligi:`,
          err.message,
        );
        await safeSend(
          chatId,
          "❌ Ma'lumotlar bazasi xatoligi. Iltimos, qayta urinib ko'ring.",
        );
      }
    }

    return;
  }

  // ── Tarqatish xabarini qayta ishlash ─────────────────────────────────────────
  if (currentState === "waiting_broadcast") {
    adminState.delete(userId); // Yuborishdan oldin rejimdan chiqish

    let users;
    try {
      users = await User.find({}, "telegramId username firstName").lean();
    } catch (err) {
      console.error(
        "[/broadcast] Ma'lumotlar bazasidan foydalanuvchilarni olib bo'lmadi:",
        err.message,
      );
      await safeSend(
        chatId,
        "❌ Ma'lumotlar bazasidan foydalanuvchilarni olib bo'lmadi. Tarqatish bekor qilindi.",
      );
      return;
    }

    if (users.length === 0) {
      await safeSend(
        chatId,
        "ℹ️ Ma'lumotlar bazasida hech qanday foydalanuvchi topilmadi. Tarqatish bekor qilindi.",
      );
      return;
    }

    await safeSend(
      chatId,
      `📤 ${users.length} ta foydalanuvchiga xabar yuborilmoqda…`,
    );
    console.log(
      `[/broadcast] ${users.length} ta foydalanuvchiga tarqatish boshlandi`,
    );

    let successCount = 0;
    const failedUsers = [];

    for (const user of users) {
      try {
        await bot.forwardMessage(user.telegramId, chatId, msg.message_id);
        successCount++;
      } catch (err) {
        console.warn(
          `[/broadcast] ${user.telegramId} ga yuborib bo'lmadi: ${err.message}`,
        );
        failedUsers.push(user);
      }
    }

    const failureCount = failedUsers.length;

    console.log(
      `[/broadcast] Tugadi — ✅ ${successCount} ta muvaffaqiyatli, ❌ ${failureCount} ta muvaffaqiyatsiz`,
    );

    // Muvaffaqiyatsiz foydalanuvchilar ro'yxatini shakllantirish
    let failedText = "";
    if (failedUsers.length > 0) {
      const failedList = failedUsers
        .map((u) => {
          const name = u.username
            ? `@${u.username}`
            : u.firstName || "Noma'lum";
          return `• ${name} (<code>${u.telegramId}</code>)`;
        })
        .join("\n");

      failedText = `\n\n❌ <b>Yetkazilmagan foydalanuvchilar:</b>\n${failedList}`;
    }

    await safeSend(
      chatId,
      `✅ Tarqatish yakunlandi.\n\n• Yetkazildi: <b>${successCount}</b>\n• Yetkazilmadi: <b>${failureCount}</b>${failedText}`,
      { parse_mode: "HTML" },
    );

    return;
  }
});

// ─── Polling xatolik ishlovchisi ──────────────────────────────────────────────

bot.on("polling_error", (err) => {
  console.error("[Polling Xatolik]", err.message);
});

bot.on("error", (err) => {
  console.error("[Bot Xatolik]", err.message);
});

// ─── Buyruqlar menyusini sozlash ─────────────────────────────────────────────

// Barcha foydalanuvchilar uchun — faqat /start
bot.setMyCommands(
  [{ command: "start", description: "🚀 Botni ishga tushirish" }],
  { scope: { type: "default" } },
);

// Admin uchun — barcha buyruqlar
bot.setMyCommands(
  [
    { command: "start", description: "🚀 Botni ishga tushirish" },
    { command: "admin", description: "👤 Foydalanuvchi qo'shish" },
    { command: "broadcast", description: "📢 Xabar tarqatish" },
  ],
  { scope: { type: "chat", chat_id: ADMIN_TELEGRAM_ID } },
);

console.log("[Bot] Ishga tushdi va xabarlar kutilmoqda…");
