#!/usr/bin/env python3
"""Find unmatched/mismatched brackets in public/crm.html's <script>.

This is a lightweight scanner (not a full JS parser) that ignores strings,
comments, and template literals well enough to catch accidental extra/missing
braces/parens introduced during edits.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass
class Tok:
    ch: str
    line: int
    col: int


OPEN = {"(": ")", "[": "]", "{": "}"}
CLOSE = {")": "(", "]": "[", "}": "{"}


def extract_script(html: str) -> str:
    start = html.index("<script>") + len("<script>")
    end = html.rindex("</script>")
    return html[start:end]


def scan(code: str) -> tuple[str, Tok | None]:
    stack: list[Tok] = []

    i = 0
    line = 1
    col = 0

    mode = "code"  # code|linec|blockc|str|tmpl
    quote = ""

    def adv(n: int = 1) -> None:
        nonlocal i, line, col
        for _ in range(n):
            if i >= len(code):
                return
            ch = code[i]
            i += 1
            if ch == "\n":
                line += 1
                col = 0
            else:
                col += 1

    while i < len(code):
        ch = code[i]
        nxt = code[i + 1] if i + 1 < len(code) else ""

        if mode == "code":
            # comments
            if ch == "/" and nxt == "/":
                mode = "linec"
                adv(2)
                continue
            if ch == "/" and nxt == "*":
                mode = "blockc"
                adv(2)
                continue

            # strings
            if ch in ('"', "'"):
                mode = "str"
                quote = ch
                adv()
                continue
            if ch == "`":
                mode = "tmpl"
                adv()
                continue

            # brackets
            if ch in OPEN:
                stack.append(Tok(ch=ch, line=line, col=col))
                adv()
                continue

            if ch in CLOSE:
                if not stack:
                    return (f"Extra closing '{ch}'", Tok(ch=ch, line=line, col=col))
                top = stack[-1]
                expected_open = CLOSE[ch]
                if top.ch != expected_open:
                    details = (
                        f"Mismatched closing '{ch}' (expected to close '{top.ch}' "
                        f"opened at line {top.line}, col {top.col})"
                    )
                    return (details, Tok(ch=ch, line=line, col=col))
                stack.pop()
                adv()
                continue

            adv()
            continue

        if mode == "linec":
            if ch == "\n":
                mode = "code"
            adv()
            continue

        if mode == "blockc":
            if ch == "*" and nxt == "/":
                adv(2)
                mode = "code"
                continue
            adv()
            continue

        if mode == "str":
            if ch == "\\":
                adv(2)
                continue
            if ch == quote:
                adv()
                mode = "code"
                quote = ""
                continue
            adv()
            continue

        if mode == "tmpl":
            if ch == "\\":
                adv(2)
                continue
            if ch == "`":
                adv()
                mode = "code"
                continue
            # Step over "${". We don't track braces within templates as JS would,
            # but any accidental extra brace/parens still surfaces elsewhere.
            if ch == "$" and nxt == "{":
                adv(2)
                continue
            adv()
            continue

    if stack:
        top = stack[-1]
        return (f"Unclosed '{top.ch}' opened", top)

    return ("OK", None)


def main() -> None:
    html = open("public/crm.html", "r", encoding="utf-8").read()
    code = extract_script(html)
    msg, tok = scan(code)
    print(msg)
    if tok:
        print(f"At script line {tok.line}, col {tok.col}: '{tok.ch}'")
        lines = code.splitlines()
        s = max(1, tok.line - 12)
        t = min(len(lines), tok.line + 12)
        for ln in range(s, t + 1):
            pref = ">" if ln == tok.line else " "
            print(f"{pref}{ln:5d} | {lines[ln-1]}")


if __name__ == "__main__":
    main()
