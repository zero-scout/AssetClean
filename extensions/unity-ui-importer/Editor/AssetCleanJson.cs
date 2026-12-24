using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace AssetClean.UI.Editor
{
    /// <summary>
    /// Zero-dependency JSON parser and writer for UIIR, skin manifests, and MCP JSON-RPC 2.0 payloads.
    /// </summary>
    internal static class AssetCleanJson
    {
        public static readonly Encoding Utf8NoBom = new UTF8Encoding(false);

        public static object Parse(string json)
        {
            if (json == null) return null;
            if (json.Length > 0 && json[0] == '\uFEFF') json = json.Substring(1);
            int idx = 0;
            object val = ParseValue(json, ref idx);
            SkipWs(json, ref idx);
            return val;
        }

        public static Dictionary<string, object> ParseObject(string json)
        {
            return Parse(json) as Dictionary<string, object> ?? new Dictionary<string, object>();
        }

        public static string Stringify(object value, bool pretty = false)
        {
            var sb = new StringBuilder();
            WriteValue(sb, value, pretty, 0);
            return sb.ToString();
        }

        public static Dictionary<string, object> AsDict(object v) => v as Dictionary<string, object>;
        public static List<object> AsList(object v) => v as List<object>;

        public static string Str(Dictionary<string, object> d, string key, string fallback = "")
        {
            if (d == null || !d.TryGetValue(key, out object v) || v == null) return fallback;
            return v.ToString();
        }

        public static bool Bool(Dictionary<string, object> d, string key, bool fallback = false)
        {
            if (d == null || !d.TryGetValue(key, out object v) || v == null) return fallback;
            if (v is bool b) return b;
            if (bool.TryParse(v.ToString(), out bool p)) return p;
            return fallback;
        }

        public static double Num(Dictionary<string, object> d, string key, double fallback = 0)
        {
            if (d == null || !d.TryGetValue(key, out object v) || v == null) return fallback;
            if (v is double dbl) return dbl;
            if (v is long l) return l;
            if (v is int i) return i;
            if (double.TryParse(v.ToString(), NumberStyles.Float, CultureInfo.InvariantCulture, out double parsed)) return parsed;
            return fallback;
        }

        private static void SkipWs(string s, ref int i)
        {
            while (i < s.Length && char.IsWhiteSpace(s[i])) i++;
        }

        private static object ParseValue(string s, ref int i)
        {
            SkipWs(s, ref i);
            if (i >= s.Length) throw new FormatException("Unexpected end of JSON");
            char c = s[i];
            if (c == '{') return ParseObj(s, ref i);
            if (c == '[') return ParseArr(s, ref i);
            if (c == '"') return ParseString(s, ref i);
            if (c == 't') { MatchWord(s, ref i, "true"); return true; }
            if (c == 'f') { MatchWord(s, ref i, "false"); return false; }
            if (c == 'n') { MatchWord(s, ref i, "null"); return null; }
            return ParseNumber(s, ref i);
        }

        private static void MatchWord(string s, ref int i, string w)
        {
            if (i + w.Length > s.Length || string.Compare(s, i, w, 0, w.Length, StringComparison.Ordinal) != 0)
                throw new FormatException("Invalid JSON literal");
            i += w.Length;
        }

        private static Dictionary<string, object> ParseObj(string s, ref int i)
        {
            var dict = new Dictionary<string, object>();
            i++; // '{'
            SkipWs(s, ref i);
            if (i < s.Length && s[i] == '}') { i++; return dict; }
            while (true)
            {
                SkipWs(s, ref i);
                string key = ParseString(s, ref i);
                SkipWs(s, ref i);
                if (i >= s.Length || s[i] != ':') throw new FormatException("Expected ':' in JSON object");
                i++;
                dict[key] = ParseValue(s, ref i);
                SkipWs(s, ref i);
                if (i >= s.Length) throw new FormatException("Unterminated JSON object");
                if (s[i] == '}') { i++; break; }
                if (s[i] != ',') throw new FormatException("Expected ',' or '}' in JSON object");
                i++;
            }
            return dict;
        }

        private static List<object> ParseArr(string s, ref int i)
        {
            var list = new List<object>();
            i++; // '['
            SkipWs(s, ref i);
            if (i < s.Length && s[i] == ']') { i++; return list; }
            while (true)
            {
                list.Add(ParseValue(s, ref i));
                SkipWs(s, ref i);
                if (i >= s.Length) throw new FormatException("Unterminated JSON array");
                if (s[i] == ']') { i++; break; }
                if (s[i] != ',') throw new FormatException("Expected ',' or ']' in JSON array");
                i++;
            }
            return list;
        }

        private static string ParseString(string s, ref int i)
        {
            if (i >= s.Length || s[i] != '"') throw new FormatException("Expected string opening quote");
            i++;
            var sb = new StringBuilder();
            while (i < s.Length)
            {
                char c = s[i++];
                if (c == '"') return sb.ToString();
                if (c == '\\')
                {
                    if (i >= s.Length) throw new FormatException("Bad escape");
                    char esc = s[i++];
                    switch (esc)
                    {
                        case '"': sb.Append('"'); break;
                        case '\\': sb.Append('\\'); break;
                        case '/': sb.Append('/'); break;
                        case 'b': sb.Append('\b'); break;
                        case 'f': sb.Append('\f'); break;
                        case 'n': sb.Append('\n'); break;
                        case 'r': sb.Append('\r'); break;
                        case 't': sb.Append('\t'); break;
                        case 'u':
                            if (i + 4 > s.Length) throw new FormatException("Bad unicode escape");
                            ushort code = ushort.Parse(s.Substring(i, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                            sb.Append((char)code);
                            i += 4;
                            break;
                        default: sb.Append(esc); break;
                    }
                }
                else sb.Append(c);
            }
            throw new FormatException("Unterminated JSON string");
        }

        private static object ParseNumber(string s, ref int i)
        {
            int start = i;
            if (s[i] == '-') i++;
            while (i < s.Length && char.IsDigit(s[i])) i++;
            bool isFloat = false;
            if (i < s.Length && s[i] == '.') { isFloat = true; i++; while (i < s.Length && char.IsDigit(s[i])) i++; }
            if (i < s.Length && (s[i] == 'e' || s[i] == 'E'))
            {
                isFloat = true;
                i++;
                if (i < s.Length && (s[i] == '+' || s[i] == '-')) i++;
                while (i < s.Length && char.IsDigit(s[i])) i++;
            }
            string raw = s.Substring(start, i - start);
            if (!isFloat && long.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out long l)) return l;
            return double.Parse(raw, NumberStyles.Float, CultureInfo.InvariantCulture);
        }

        private static void WriteValue(StringBuilder sb, object v, bool pretty, int depth)
        {
            if (v == null) { sb.Append("null"); return; }
            if (v is bool b) { sb.Append(b ? "true" : "false"); return; }
            if (v is string s) { WriteStr(sb, s); return; }
            if (v is int || v is long) { sb.Append(Convert.ToString(v, CultureInfo.InvariantCulture)); return; }
            if (v is float || v is double || v is decimal)
            {
                double d = Convert.ToDouble(v, CultureInfo.InvariantCulture);
                sb.Append(double.IsNaN(d) || double.IsInfinity(d) ? "0" : d.ToString("G15", CultureInfo.InvariantCulture));
                return;
            }
            if (v is IDictionary dict)
            {
                sb.Append('{');
                bool first = true;
                foreach (DictionaryEntry e in dict)
                {
                    if (!first) sb.Append(',');
                    if (pretty) { sb.Append('\n'); sb.Append(' ', (depth + 1) * 2); }
                    WriteStr(sb, e.Key?.ToString() ?? string.Empty);
                    sb.Append(pretty ? ": " : ":");
                    WriteValue(sb, e.Value, pretty, depth + 1);
                    first = false;
                }
                if (!first && pretty) { sb.Append('\n'); sb.Append(' ', depth * 2); }
                sb.Append('}');
                return;
            }
            if (v is IEnumerable list)
            {
                sb.Append('[');
                bool first = true;
                foreach (object item in list)
                {
                    if (!first) sb.Append(',');
                    if (pretty) { sb.Append('\n'); sb.Append(' ', (depth + 1) * 2); }
                    WriteValue(sb, item, pretty, depth + 1);
                    first = false;
                }
                if (!first && pretty) { sb.Append('\n'); sb.Append(' ', depth * 2); }
                sb.Append(']');
                return;
            }
            WriteStr(sb, v.ToString());
        }

        private static void WriteStr(StringBuilder sb, string s)
        {
            sb.Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        else sb.Append(c);
                        break;
                }
            }
            sb.Append('"');
        }
    }
}
