export const CANON = '1234567890qwertyuiopasdfghjklzxcvbnm'.split('');
export const LAYOUTS = {
  16: ['1234', 'qwer', 'asdf', 'zxcv'],
  36: ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm']
};

export function charFromEvent(e: KeyboardEvent) {
  let code = e.code || '';
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  let k = e.key;
  return k && k.length === 1 ? k.toLowerCase() : '';
}
