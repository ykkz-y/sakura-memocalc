// MemoCalc.js - サクラエディタ用の計算マクロ (JScript)
// HATENA 氏の「めも電卓」に着想を得た非公式のマクロ
//
// 数式の行で実行すると、次の行に計算結果を挿入する。
// 結果行の直下で再実行すると、結果行を書き換える。
// 数式でない行では普通の改行になるので、Enter に割り当てて使える。

// ===== 設定 =====
var ANS_PREFIX = "  = ";                 // 結果行の頭
var ERR_PREFIX = "  ! ";                 // エラー行の頭
var CALC_EXT = /\.(calc|mcalc)$/i;       // 計算モードにする拡張子
var CALC_UNTITLED = true;                // 無題のファイルも計算モードにする
var COMMA = true;                        // 結果を3桁カンマ区切りにする
var USER_FUNC_FILE = "UserFunc.Dat";     // マクロと同じフォルダに置く

// ===== 文法 =====
var NAME_CHARS = "A-Za-z_\\u3041-\\u3096\\u30A1-\\u30FA\\u30FC\\u4E00-\\u9FFF";
var NAME = "[" + NAME_CHARS + "][0-9" + NAME_CHARS + "]*";
var RE_NAME = new RegExp("^" + NAME + "$");
var RE_ASSIGN = new RegExp("^\\s*(" + NAME + ")\\s*=(?!=)\\s*(.+)$");
var RE_FUNCDEF = new RegExp("^\\s*(" + NAME + ")\\s*\\(([^)]*)\\)\\s*=\\s*(.+)$");
var RE_CALL_NAME = new RegExp("(" + NAME + ")\\s*$");
var RE_RESULT = /^  [=!] /;
var RE_LITERAL = /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/;

var CONSTS = { pi: Math.PI, e: Math.E };

function sum() {
    var s = 0;
    for (var i = 0; i < arguments.length; i++) s += arguments[i];
    return s;
}
function avg() { return sum.apply(null, arguments) / arguments.length; }
function fact(n) {
    if (n < 0 || n != Math.floor(n)) throw rt("fact の引数は 0 以上の整数です");
    if (n > 170) throw rt("fact の引数は 170 以下です");
    var r = 1;
    for (var i = 2; i <= n; i++) r *= i;
    return r;
}
// 10^n 倍する。掛け算の誤差を避けるため指数部を書き換える
function shift10(x, n) {
    var p = String(x).split("e");
    return Number(p[0] + "e" + (Number(p[1] || 0) + n));
}
// Excel の ROUND と同じ四捨五入 (0.5 は 0 から遠いほうへ)。n が負なら整数部を丸める
function round(x, n) {
    n = trunc(n || 0);
    var a = shift10(Number(Math.abs(x).toPrecision(15)), n);
    if (!(a < 1e15)) return x;
    a = shift10(Math.floor(a + 0.5), -n);
    return x < 0 ? -a : a;
}
function trunc(x) { return x < 0 ? Math.ceil(x) : Math.floor(x); }

// 名前: [引数の数 (-1 は可変), 実装]
var BUILTIN = {
    sin:   [1, Math.sin],
    cos:   [1, Math.cos],
    tan:   [1, Math.tan],
    asin:  [1, Math.asin],
    acos:  [1, Math.acos],
    atan:  [1, Math.atan],
    atan2: [2, Math.atan2],
    sqr:   [1, Math.sqrt],
    sqrt:  [1, Math.sqrt],
    abs:   [1, Math.abs],
    pow:   [2, Math.pow],
    exp:   [1, Math.exp],
    ln:    [1, Math.log],
    log:   [1, function (x) { return Math.log(x) / Math.LN10; }],
    int:   [1, Math.floor],
    fix:   [1, trunc],
    floor: [1, Math.floor],
    ceil:  [1, Math.ceil],
    round: [-1, round],
    rad:   [1, function (x) { return x * Math.PI / 180; }],
    deg:   [1, function (x) { return x * 180 / Math.PI; }],
    max:   [-1, Math.max],
    min:   [-1, Math.min],
    sum:   [-1, sum],
    avg:   [-1, avg],
    fact:  [1, fact],
    pi:    [0, function () { return Math.PI; }]
};

function syn(msg) { return { syntax: true, msg: msg }; }
function rt(msg) { return { syntax: false, msg: msg }; }

// 全角→半角、コメント除去
function normalize(s) {
    s = s.replace(/\/\/.*$/, "");
    s = s.replace(/[０-９．＋－＊／（）＾％＝；，]/g, function (c) {
        return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
    });
    s = s.replace(/×/g, "*").replace(/÷/g, "/").replace(/\u2212/g, "-");
    return s.replace(/^\s+|\s+$/g, "");
}

// 関数の引数の数。可変なら -1、未定義なら null
function arity(name, funcs) {
    var key = name.toLowerCase();
    if (funcs.hasOwnProperty(key)) return funcs[key].params.length;
    return BUILTIN.hasOwnProperty(key) ? BUILTIN[key][0] : null;
}

// s の open 番目の "(" に対応するかっこの直下に ";" があるか
function hasSemicolon(s, open) {
    for (var i = open + 1, depth = 0; i < s.length; i++) {
        var c = s.charAt(i);
        if (c == "(") depth++;
        else if (c == ")") { if (depth-- == 0) return false; }
        else if (c == ";" && depth == 0) return true;
    }
    return false;
}

// 桁区切りのカンマを除く。引数を 2 個以上とれる関数のかっこの中では、
// "," を引数の区切りとして残す (";" で区切ってあれば "," は桁区切りとみなす)
function stripCommas(s, funcs) {
    var out = "", stack = [], sep = false;
    for (var i = 0; i < s.length; i++) {
        var c = s.charAt(i);
        if (c == "(") {
            stack.push(sep);
            var m = s.substring(0, i).match(RE_CALL_NAME);
            sep = !!m && arity(m[1], funcs) != 1 && !hasSemicolon(s, i);
        } else if (c == ")") {
            sep = stack.length > 0 ? stack.pop() : false;
        } else if (c == "," && !sep && /\d$/.test(out) && /^\d{3}(?!\d)/.test(s.substring(i + 1))) {
            continue;
        }
        out += c;
    }
    return out;
}

function tokenize(s) {
    var re = new RegExp("\\s*(?:(\\d+\\.?\\d*(?:[eE][-+]?\\d+)?|\\.\\d+(?:[eE][-+]?\\d+)?)|(" + NAME + ")|([-+*/%^();,]))", "g");
    var tokens = [], pos = 0, m;
    while (pos < s.length) {
        re.lastIndex = pos;
        m = re.exec(s);
        if (!m || m.index != pos) {
            if (/^\s*$/.test(s.substring(pos))) break;
            throw syn("不正な文字: " + s.substring(pos).replace(/^\s+/, "").charAt(0));
        }
        if (m[1]) tokens.push({ type: "num", v: parseFloat(m[1]) });
        else if (m[2]) tokens.push({ type: "name", v: m[2] });
        else tokens.push({ type: "op", v: m[3] });
        pos = re.lastIndex;
    }
    return tokens;
}

function evaluate(src, vars, funcs, depth) {
    if (depth > 50) throw rt("関数の呼び出しが深すぎます");
    var t = tokenize(stripCommas(src, funcs)), i = 0;

    function peek() { return i < t.length ? t[i] : null; }
    function isOp(c) { var k = peek(); return k && k.type == "op" && k.v == c; }
    function expect(c) { if (!isOp(c)) throw syn("'" + c + "' がありません"); i++; }

    function expr() {
        var v = term();
        while (isOp("+") || isOp("-")) {
            var o = t[i++].v, r = term();
            v = o == "+" ? v + r : v - r;
        }
        return v;
    }
    function term() {
        var v = unary();
        while (isOp("*") || isOp("/") || isOp("%")) {
            var o = t[i++].v, r = unary();
            if (o == "*") { v *= r; continue; }
            if (r == 0) throw rt("0 で割りました");
            v = o == "/" ? v / r : v % r;
        }
        return v;
    }
    function unary() {
        if (isOp("-")) { i++; return -unary(); }
        if (isOp("+")) { i++; return unary(); }
        return power();
    }
    function power() {
        var v = primary();
        if (isOp("^")) { i++; v = Math.pow(v, unary()); }
        return v;
    }
    function primary() {
        var k = peek();
        if (!k) throw syn("式が途中で終わっています");
        if (k.type == "num") { i++; return k.v; }
        if (isOp("(")) { i++; var v = expr(); expect(")"); return v; }
        if (k.type == "name") {
            i++;
            var key = k.v.toLowerCase();
            if (isOp("(")) {
                i++;
                var args = [];
                if (!isOp(")")) {
                    args.push(expr());
                    while (isOp(";") || isOp(",")) { i++; args.push(expr()); }
                }
                expect(")");
                return callFunc(k.v, args, vars, funcs, depth);
            }
            if (vars.hasOwnProperty(key)) return vars[key];
            if (CONSTS.hasOwnProperty(key)) return CONSTS[key];
            throw rt("未定義の変数: " + k.v);
        }
        throw syn("不正な記号: " + k.v);
    }

    var v = expr();
    if (i < t.length) throw syn("余分な記述: " + t[i].v);
    return v;
}

function callFunc(name, args, vars, funcs, depth) {
    var key = name.toLowerCase();
    if (funcs.hasOwnProperty(key)) {
        var f = funcs[key];
        if (args.length != f.params.length) throw rt(name + " の引数は " + f.params.length + " 個です");
        var local = {};
        for (var k in vars) if (vars.hasOwnProperty(k)) local[k] = vars[k];
        for (var j = 0; j < f.params.length; j++) local[f.params[j]] = args[j];
        return evaluate(f.body, local, funcs, depth + 1);
    }
    if (BUILTIN.hasOwnProperty(key)) {
        var b = BUILTIN[key];
        if (b[0] >= 0 && args.length != b[0]) throw rt(name + " の引数は " + b[0] + " 個です");
        return b[1].apply(null, args);
    }
    throw rt("未定義の関数: " + name);
}

// f(x;y)=式 を funcs に登録する。引数名が不正 (x$ など) なら登録しない
function defineFunc(m, funcs) {
    var params = m[2].replace(/^\s+|\s+$/g, "") == "" ? [] : m[2].split(/[;,]/);
    for (var i = 0; i < params.length; i++) {
        params[i] = params[i].replace(/^\s+|\s+$/g, "").toLowerCase();
        if (!RE_NAME.test(params[i])) return false;
    }
    funcs[m[1].toLowerCase()] = { params: params, body: m[3] };
    return true;
}

function formatNumber(v) {
    if (!isFinite(v)) throw rt("計算結果が数値になりません");
    v = parseFloat(v.toPrecision(12));
    if (v == 0) v = 0;
    var s = String(v);
    if (COMMA && !/e/.test(s)) {
        var p = s.split(".");
        p[0] = p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        s = p.join(".");
    }
    return s;
}

function parseResult(line) {
    if (line.indexOf(ANS_PREFIX) != 0) return null;
    var v = parseFloat(line.substring(ANS_PREFIX.length).replace(/,/g, ""));
    return isNaN(v) ? null : v;
}

// 1 行を計算する。戻り値: null = 数式ではない, "" = 関数定義, それ以外 = 結果行
function processLine(line, ctx) {
    if (RE_RESULT.test(line)) return null;
    var s = normalize(line);
    if (s == "") return null;
    var m = s.match(RE_FUNCDEF);
    if (m && defineFunc(m, ctx.funcs)) return "";

    var name = null, expr = s;
    if ((m = s.match(RE_ASSIGN))) { name = m[1].toLowerCase(); expr = m[2]; }
    expr = expr.replace(/\s*=\s*$/, "");
    if (!name && RE_LITERAL.test(stripCommas(expr, ctx.funcs))) return null;

    try {
        var v = evaluate(expr, ctx.vars, ctx.funcs, 0);
        var text = ANS_PREFIX + formatNumber(v);
        if (name) ctx.vars[name] = v;
        ctx.vars.ans = v;
        return text;
    } catch (e) {
        if (e.syntax === undefined) throw e;
        if (e.syntax) return null;
        // 数字と演算子を含む行だけエラーを出す (普通の文章を誤検出しないため)
        if (/\d/.test(expr) && /[-+*\/^%]/.test(expr)) return ERR_PREFIX + e.msg;
        return null;
    }
}

function loadUserFuncs(funcs) {
    try {
        var dir = Editor.ExpandParameter("$M").replace(/[^\\\/]*$/, "");
        var fso = new ActiveXObject("Scripting.FileSystemObject");
        var path = dir + USER_FUNC_FILE;
        if (!fso.FileExists(path)) return;
        var f = fso.OpenTextFile(path, 1, false, 0);
        while (!f.AtEndOfStream) {
            var m = normalize(f.ReadLine()).match(RE_FUNCDEF);
            if (m) defineFunc(m, funcs);
        }
        f.Close();
    } catch (e) {
    }
}

function stripEol(s) { return s.replace(/[\r\n]+$/, ""); }

// カーソル行より上を読んで、変数・関数・ans を復元する
function buildContext(y) {
    var ctx = { vars: {}, funcs: {} };
    loadUserFuncs(ctx.funcs);
    for (var i = 1; i < y; i++) {
        var line = stripEol(Editor.GetLineStr(i));
        if (RE_RESULT.test(line)) {
            var v = parseResult(line);
            if (v !== null) ctx.vars.ans = v;
            continue;
        }
        processLine(line, ctx);
    }
    return ctx;
}

function isCalcFile() {
    var f = Editor.GetFilename();
    if (!f) return CALC_UNTITLED;
    return CALC_EXT.test(f);
}

function main() {
    if (!isCalcFile()) { Editor.Char(13); return; }

    var y = parseInt(Editor.ExpandParameter("$y"), 10);
    var raw = Editor.GetLineStr(y);
    var eolMatch = raw.match(/(\r\n|\r|\n)$/);
    var eol = eolMatch ? eolMatch[1] : "\r\n";
    var line = stripEol(raw);

    var out = processLine(line, buildContext(y));
    if (out === null) { Editor.Char(13); return; }

    var count = Editor.GetLineCount(0);
    var below = y < count ? stripEol(Editor.GetLineStr(y + 1)) : null;

    if (out != "" && below !== null && RE_RESULT.test(below)) {
        Editor.MoveCursor(y + 1, 1, 0);
        Editor.LineDeleteToEnd();
        Editor.InsText(out);
        if (y + 2 <= Editor.GetLineCount(0)) Editor.MoveCursor(y + 2, 1, 0);
        else Editor.InsText(eol);
        return;
    }
    Editor.MoveCursor(y, line.length + 1, 0);
    Editor.InsText(out == "" ? eol : eol + out + eol);
}

main();
