'use strict';

// Practical Persian-to-Finglish romanizer for terminal display.
// It uses common-word exceptions plus contextual letter rules. It is not
// scholarly transliteration and deliberately leaves Latin text untouched.

const DIGITS = Object.freeze({
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9'
});

const NORMALIZE = Object.freeze({
  'ي': 'ی', 'ى': 'ی', 'ئ': 'ی',
  'ك': 'ک',
  'أ': 'ا', 'إ': 'ا', 'ٱ': 'ا',
  'ۀ': 'ه', 'ة': 'ه',
  'ؤ': 'و',
  'ـ': ''
});

const WORDS = Object.freeze({
  'سلام': 'salam', 'درود': 'dorood', 'خداحافظ': 'khodahafez',
  'خدا': 'khoda', 'ممنون': 'mamnoon', 'مرسی': 'merci',
  'لطفا': 'lotfan', 'لطفاً': 'lotfan', 'ببخشید': 'bebakhshid',
  'خواهش': 'khahesh', 'خواهر': 'khahar', 'خواندن': 'khandan',
  'می': 'mi', 'نمی': 'nemi', 'ی': 'i', 'میکنم': 'mikonam', 'می‌کنم': 'mikonam',
  'کنم': 'konam', 'کنیم': 'konim', 'کنی': 'koni', 'کنه': 'kone',
  'میکنی': 'mikoni', 'می‌کنی': 'mikoni', 'میکنه': 'mikone', 'می‌کنه': 'mikone',
  'میخوام': 'mikham', 'می‌خوام': 'mikham', 'نمیخوام': 'nemikham', 'نمی‌خوام': 'nemikham',
  'میخواد': 'mikhad', 'می‌خواد': 'mikhad', 'میخوای': 'mikhay', 'می‌خوای': 'mikhay',
  'می‌شه': 'mishe', 'میشه': 'mishe', 'نمیشه': 'nemishe', 'نمی‌شه': 'nemishe',
  'چطور': 'chetor', 'چجور': 'chejoor', 'دیگه': 'dige', 'مگه': 'mage',
  'گفت': 'goft', 'گفتم': 'goftam', 'گفته': 'gofte', 'گفتی': 'gofti',
  'گرفتم': 'gereftam', 'گرفته': 'gerefte', 'گرفتی': 'gerefti',
  'حرف': 'harf', 'حرفی': 'harfi', 'حرفم': 'harfam', 'میدم': 'midam',
  'ندارم': 'nadaram', 'نداری': 'nadari', 'نداره': 'nadare', 'نمیاد': 'nemiad',
  'میشم': 'misham', 'میشی': 'mishi', 'میشیم': 'mishim',
  'میدونم': 'midunam', 'می‌دونم': 'midunam', 'دونم': 'dunam',
  'نمیدونم': 'nemidunam', 'نمی‌دونم': 'nemidunam',
  'میدونی': 'miduni', 'می‌دونی': 'miduni',
  'میگم': 'migam', 'می‌گم': 'migam', 'میگه': 'mige', 'می‌گه': 'mige',
  'میگن': 'migan', 'می‌گن': 'migan', 'میاد': 'miad', 'میام': 'miam',
  'میرم': 'miram', 'میری': 'miri', 'میره': 'mire',
  'بریم': 'berim', 'برم': 'beram', 'برو': 'boro', 'بیا': 'bia',
  'ببین': 'bebin', 'ببینم': 'bebinam', 'ببینید': 'bebinid',
  'باشه': 'bashe', 'باش': 'bash', 'هستم': 'hastam', 'هستی': 'hasti',
  'هستیم': 'hastim', 'هست': 'hast', 'هستش': 'hastesh',
  'نیستم': 'nistam', 'نیستی': 'nisti', 'نیست': 'nist',
  'بودم': 'boodam', 'بود': 'bood', 'دارم': 'daram', 'داری': 'dari',
  'داره': 'dare', 'دارن': 'daran', 'باید': 'bayad',
  'میتونم': 'mitunam', 'می‌تونم': 'mitunam', 'میتونی': 'mituni',
  'می‌تونی': 'mituni', 'تونی': 'tuni', 'نمیتونم': 'nemitunam',
  'نمی‌تونم': 'nemitunam', 'میتونه': 'mitune', 'می‌تونه': 'mitune',
  'خوب': 'khoob', 'خوبه': 'khoobe', 'خوبی': 'khoobi', 'خوبم': 'khoobam',
  'خوبن': 'khooban', 'خود': 'khod', 'خودم': 'khodam', 'خودت': 'khodet',
  'خیلی': 'kheili', 'خوش': 'khosh', 'خوشحال': 'khoshhal',
  'خواب': 'khab', 'خونه': 'khoone', 'خانه': 'khane',
  'چطوری': 'chetori', 'چجوری': 'chejoori', 'چرا': 'chera',
  'چیزی': 'chizi', 'چیز': 'chiz', 'چیه': 'chie', 'چی': 'chi',
  'چه': 'che', 'کجا': 'koja', 'کی': 'ki', 'کیه': 'kie', 'که': 'ke',
  'این': 'in', 'اینا': 'ina', 'اینجا': 'inja', 'اینجوری': 'injuri',
  'ایران': 'iran', 'ایرانی': 'irani', 'ایده': 'ide',
  'اون': 'oon', 'اونا': 'oona', 'او': 'oo', 'اول': 'avval', 'آخر': 'akhar',
  'آره': 'are', 'اره': 'are', 'نه': 'na', 'بله': 'bale',
  'هم': 'ham', 'همه': 'hame', 'همین': 'hamin', 'همیشه': 'hamishe',
  'هیچ': 'hich', 'هیچی': 'hichi', 'چون': 'chon', 'ولی': 'vali',
  'اما': 'amma', 'اگه': 'age', 'اگر': 'agar', 'پس': 'pas',
  'برای': 'baraye', 'واسه': 'vase', 'رو': 'ro', 'روی': 'rooye',
  'از': 'az', 'با': 'ba', 'تا': 'ta', 'تو': 'to',
  'من': 'man', 'ما': 'ma', 'شما': 'shoma',
  'الان': 'alan', 'امروز': 'emrooz', 'فردا': 'farda', 'دیروز': 'dirooz',
  'بعد': 'bad', 'قبل': 'ghabl', 'مردم': 'mardom',
  'آدم': 'adam', 'آدما': 'adama', 'اسم': 'esm', 'اسمش': 'esmesh',
  'دنیا': 'donya', 'زیاد': 'ziad', 'فارسی': 'farsi', 'فینگلیش': 'finglish',
  'حروف': 'horof', 'الگوریتم': 'algoritm', 'سرور': 'server', 'پلیر': 'player',
  'بازیکن': 'bazikon', 'پیام': 'payam', 'روز': 'rooz',
  'دوست': 'doost', 'دوستم': 'doostam', 'دوستت': 'dooset',
  'علی': 'ali', 'محمد': 'mohammad', 'محمود': 'mahmood', 'مهدی': 'mahdi',
  'حسین': 'hossein', 'حسن': 'hasan', 'رضا': 'reza', 'فاطمه': 'fatemeh',
  'زهرا': 'zahra', 'سعید': 'saeed', 'آرین': 'aarin',
  'مخصوص': 'makhsoos', 'معلوم': 'maloom', 'عاشق': 'ashegh', 'عشق': 'eshgh',
  'واقعاً': 'vaghean', 'واقعی': 'vaghei', 'قشنگ': 'ghashang',
  'قشنگه': 'ghashange', 'عالی': 'aali', 'عالیه': 'aalie', 'فکر': 'fekr',
  'فک': 'fek', 'کن': 'kon', 'میگیره': 'migire', 'می‌گیره': 'migire',
  'چت': 'chat', 'میکنی': 'mikoni'
});

const LETTERS = Object.freeze({
  'ا': 'a', 'آ': 'aa',
  'ب': 'b', 'پ': 'p', 'ت': 't', 'ث': 's',
  'ج': 'j', 'چ': 'ch', 'ح': 'h', 'خ': 'kh',
  'د': 'd', 'ذ': 'z', 'ر': 'r', 'ز': 'z',
  'ژ': 'zh', 'س': 's', 'ش': 'sh', 'ص': 's',
  'ض': 'z', 'ط': 't', 'ظ': 'z', 'غ': 'gh',
  'ف': 'f', 'ق': 'gh', 'ک': 'k', 'گ': 'g',
  'ل': 'l', 'م': 'm', 'ن': 'n', 'ع': '',
  'ء': '', 'ؤ': 'o', 'ئ': 'y'
});

const ARABIC_RUN = /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufeff]+(?:[\u200c\u200d][\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufeff]+)*/gu;
const VOWELS = new Set(['ا', 'آ', 'ی', 'و']);

function normalizePersianWord(value) {
  return String(value)
    .normalize('NFKC')
    .replace(/[\u064a\u0649\u0626]/g, 'ی')
    .replace(/\u0643/g, 'ک')
    .replace(/[\u0623\u0625\u0671]/g, 'ا')
    .replace(/[\u0629\u06c0]/g, 'ه')
    .replace(/[\u064b-\u065f\u0670\u06d6-\u06ed]/g, '')
    .replace(/[\u0640\u200d]/g, '');
}

function transliterateWord(input) {
  const word = normalizePersianWord(input);
  if (!word) return '';
  if (Object.prototype.hasOwnProperty.call(WORDS, word)) return WORDS[word];

  if (word.includes('\u200c')) {
    const parts = word.split('\u200c').filter(Boolean);
    if (parts.length > 1) {
      if (parts[0] === 'نمی') return 'nemi' + parts.slice(1).map(transliterateWord).join('');
      if (parts[0] === 'می') return 'mi' + parts.slice(1).map(transliterateWord).join('');
      return parts.map(transliterateWord).join('');
    }
  }

  // Persian "خوا" is commonly pronounced "kha" (khab, khahar, khahesh).
  if (word.startsWith('خوا')) return 'kha' + transliterateWord(word.slice(3));

  // Prefixes are kept as spoken units even when no half-space is present.
  if (word.startsWith('نمی') && word.length > 3) return 'nemi' + transliterateWord(word.slice(3));
  if (word.startsWith('می') && word.length > 2) return 'mi' + transliterateWord(word.slice(2));

  const chars = Array.from(word);
  let output = '';
  for (let i = 0; i < chars.length; i += 1) {
    const char = chars[i];
    const previous = chars[i - 1] || '';
    const next = chars[i + 1] || '';

    if (char === 'و') {
      if (i === 0 && next === 'ا') {
        output += 'oo';
        i += 1;
      } else if (i === 0) {
        output += 'v';
      } else if (VOWELS.has(next)) {
        output += 'v';
      } else if (!next) {
        output += 'o';
      } else if (previous && !VOWELS.has(previous)) {
        output += 'oo';
      } else {
        output += 'v';
      }
      continue;
    }

    if (char === 'ی') {
      output += i === 0 || VOWELS.has(next) ? 'y' : 'i';
      continue;
    }

    if (char === 'ه') {
      output += i === chars.length - 1
        ? (previous === 'ا' || previous === 'آ' ? 'h' : 'e')
        : 'h';
      continue;
    }

    if (char === 'ع') {
      output += i === 0 ? 'a' : '';
      continue;
    }

    output += LETTERS[char] ?? char;
  }

  return output;
}

function toFinglish(value) {
  return String(value ?? '')
    .normalize('NFC')
    .replace(/[۰-۹٠-٩]/g, digit => ({
      '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
      '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
      '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
      '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9'
    })[digit] || digit)
    .replace(/؟/g, '?')
    .replace(/،/g, ',')
    .replace(/؛/g, ';')
    .replace(ARABIC_RUN, run => transliterateWord(run));
}

module.exports = { toFinglish, transliterateWord, normalizePersianWord };
