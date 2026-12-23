var v=`import ast, asyncio, builtins, importlib, io, json, os, sys, time, traceback, types
import palmleaf_js as _js
from pyodide.code import CodeRunner, find_imports

ROOT = "/home/pyodide/work"
os.makedirs(ROOT, exist_ok=True)
os.environ["MPLBACKEND"] = "module://palmleaf_mpl"
os.environ["HOME"] = "/home/pyodide"
os.environ["MPLCONFIGDIR"] = "/tmp/mpl"
# Unbuffered, so prompts and print(end="") show at once.
sys.stdout = io.TextIOWrapper(open(1, "wb", 0, closefd=False), encoding="utf-8", errors="replace", write_through=True)
sys.stderr = io.TextIOWrapper(open(2, "wb", 0, closefd=False), encoding="utf-8", errors="backslashreplace", write_through=True)


def _readline():
    line = _js.readLine()
    if line is None:
        raise KeyboardInterrupt
    return str(line)


class _Stdin(io.TextIOBase):
    encoding = "utf-8"

    def readable(self):
        return True

    def readline(self, size=-1):
        return _readline() + "\\n"

    def read(self, size=-1):
        return self.readline()


def _input(prompt=""):
    if prompt != "":
        sys.stdout.write(str(prompt))
    return _readline()


sys.stdin = _Stdin()
builtins.input = _input


def _sleep(seconds):
    if seconds < 0:
        raise ValueError("sleep length must be non-negative")
    if _js.sleep(float(seconds)):
        raise KeyboardInterrupt


time.sleep = _sleep

_mpl = types.ModuleType("palmleaf_mpl")
_mpl.__loader__ = None
MPL_SRC = '''
import io
from matplotlib.backends.backend_agg import FigureCanvasAgg as FigureCanvas
from matplotlib.backend_bases import FigureManagerBase as FigureManager
from matplotlib._pylab_helpers import Gcf
import palmleaf_js as _js

def show(*args, **kwargs):
    for m in Gcf.get_all_fig_managers():
        b = io.BytesIO()
        m.canvas.figure.savefig(b, format="png", dpi=160, bbox_inches="tight")
        _js.image(b.getvalue())
    Gcf.destroy_all()
'''
_site = "/home/pyodide/lib"
os.makedirs(_site, exist_ok=True)
with open(_site + "/palmleaf_mpl.py", "w") as f:
    f.write(MPL_SRC)
sys.path.append(_site)

_main = types.ModuleType("__main__")
_builtin_main = sys.modules.get("__main__")


def needed_imports(path):
    """Module names a script needs, following imports into the user's own files."""
    base = os.path.dirname(path)
    seen, names, todo = set(), set(), [path]
    while todo:
        p = todo.pop()
        if p in seen:
            continue
        seen.add(p)
        try:
            with open(p, encoding="utf-8") as f:
                src = f.read()
            found = find_imports(src)
        except Exception:
            continue
        for n in found:
            local = False
            for b in {base, ROOT}:
                top = os.path.join(b, n)
                if os.path.isfile(top + ".py"):
                    todo.append(top + ".py")
                    local = True
                elif os.path.isdir(top):
                    local = True
                    for d, _, fs in os.walk(top):
                        todo += [os.path.join(d, x) for x in fs if x.endswith(".py")]
            if not local:
                names.add(n)
    return "\\n".join("import " + n for n in sorted(names))


def _print_error(e):
    tb = e.__traceback__
    first = tb
    while first and not first.tb_frame.f_code.co_filename.startswith(ROOT) and first.tb_frame.f_code.co_filename != "<console>":
        first = first.tb_next
    te = traceback.TracebackException(type(e), e, first if first else None, compact=True)
    text = "".join(te.format()).replace(ROOT + "/", "")
    if not first and text.startswith("Traceback"):
        text = "".join(te.format_exception_only()).replace(ROOT + "/", "")
    sys.stderr.write(text)
    if isinstance(e, ModuleNotFoundError) and e.name:
        _js.missing(e.name.split(".")[0])


def _purge():
    for name, m in list(sys.modules.items()):
        f = getattr(m, "__file__", None)
        if f and str(f).startswith(ROOT):
            del sys.modules[name]
    importlib.invalidate_caches()
    import linecache
    linecache.clearcache()


async def _settle():
    me = asyncio.current_task()
    while True:
        left = [t for t in asyncio.all_tasks() if t is not me and not t.done() and getattr(t, "_pl_user", True) and t not in _known]
        if not left:
            return
        await asyncio.gather(*left)


_known = set()


async def run_file(path):
    global _main, _known
    _purge()
    base = os.path.dirname(path)
    os.chdir(base)
    keep = [p for p in sys.path if not p.startswith(ROOT)]
    sys.path[:] = [base] + ([ROOT] if base != ROOT else []) + keep
    sys.argv = [path]
    _main = types.ModuleType("__main__")
    _main.__file__ = path
    sys.modules["__main__"] = _main
    try:
        _known = set(asyncio.all_tasks())
    except RuntimeError:
        _known = set()
    code = 0
    try:
        with open(path, encoding="utf-8") as f:
            src = f.read()
        runner = CodeRunner(src, return_mode="none", filename=path, flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT).compile()
        await runner.run_async(_main.__dict__)
        await _settle()
    except SystemExit as e:
        code = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
        if isinstance(e.code, str):
            sys.stderr.write(e.code + "\\n")
    except KeyboardInterrupt:
        code = -1
    except BaseException as e:
        code = 1
        _print_error(e)
    sys.stdout.flush()
    sys.stderr.flush()
    return code


async def console(src):
    try:
        tree = ast.parse(src, "<console>")
        last = tree.body and isinstance(tree.body[-1], ast.Expr)
        runner = CodeRunner(src, return_mode="last_expr" if last else "none", filename="<console>", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT).compile()
        r = await runner.run_async(_main.__dict__)
        if r is not None:
            sys.stdout.write(repr(r) + "\\n")
            _main.__dict__["_"] = r
    except KeyboardInterrupt:
        return -1
    except SystemExit:
        return 0
    except BaseException as e:
        _print_error(e)
        return 1
    return 0


# ---- editor help ----

def lint(path, src):
    out = []
    try:
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            tree = compile(src, path, "exec", ast.PyCF_ONLY_AST | ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
    except SyntaxError as e:
        ln = e.lineno or 1
        c = max((e.offset or 1) - 1, 0)
        ec = (e.end_offset - 1) if e.end_offset and e.end_lineno == ln else c + 1
        return json.dumps([dict(line=ln, col=c, end=max(ec, c + 1), sev="error", msg=e.msg)])
    except Exception as e:
        return json.dumps([dict(line=1, col=0, end=1, sev="error", msg=str(e))])
    from pyflakes import checker
    import pyflakes.messages as pm
    for m in checker.Checker(tree, path).messages:
        msg = m.message % m.message_args
        sev = "error" if isinstance(m, pm.UndefinedName) else "warning"
        lines = src.split("\\n")
        text = lines[m.lineno - 1] if 0 < m.lineno <= len(lines) else ""
        col = len(text.encode()[:m.col].decode(errors="ignore"))
        end = col
        while end < len(text) and (text[end].isalnum() or text[end] in "_."):
            end += 1
        out.append(dict(line=m.lineno, col=col, end=max(end, col + 1), sev=sev, msg=msg[0].upper() + msg[1:]))
    return json.dumps(out)


_proj = None


def _script(path, src):
    global _proj
    import jedi
    from jedi.api.environment import InterpreterEnvironment
    if _proj is None:
        jedi.settings.cache_directory = "/tmp/jedi"
        _proj = jedi.Project(ROOT, sys_path=None)
        _proj._environment = InterpreterEnvironment()
    return jedi.Script(src, path=path, project=_proj, environment=_proj._environment)


def complete(path, src, line, col):
    s = _script(path, src)
    out = []
    for c in s.complete(line, col)[:150]:
        if c.name.startswith("__") and not src.split("\\n")[line - 1][:col].endswith("_"):
            continue
        out.append([c.name_with_symbols, c.type])
    return json.dumps(out)


def info(path, src, line, col):
    s = _script(path, src)
    sigs = s.get_signatures(line, col)
    if sigs:
        g = sigs[0]
        return json.dumps(dict(title=g.to_string(), doc=(g.docstring(raw=True) or "")[:1500]))
    for d in s.help(line, col)[:1]:
        full = d.docstring()
        return json.dumps(dict(title=d.description, doc=full[:1500]))
    return "null"


def tidy(src):
    import autopep8
    return autopep8.fix_code(src, options={"max_line_length": 88})


def packages():
    import importlib.metadata as im
    seen = {}
    for d in im.distributions():
        n = d.metadata["Name"]
        if n:
            seen[n] = d.version
    return json.dumps(sorted(seen.items(), key=lambda x: x[0].lower()))
`;var m=new URL("./py/",self.location.href).href,a="/home/pyodide/work",s,b,c,A,_;var i=(e,t)=>self.postMessage(e,t||[]),l=[],y=150,j=0,N={out:new TextDecoder,err:new TextDecoder};function p(){l.length&&(i({t:"out",parts:l}),l=[]),j=performance.now()}function x(e,t){let n=N[e].decode(t,{stream:!0});if(n){let r=l[l.length-1];r&&r[0]===e?r[1]+=n:l.push([e,n]);let o=performance.now();y=Math.min(150,y+(o-j)*.5),y>=1?(y--,p()):(o-j>30||l[l.length-1][1].length>32768)&&p()}return t.length}var E=()=>_&&_[0]===2,f=()=>{_&&(_[0]=0)},D={readLine(){if(p(),!c)throw new Error("input() needs the app to be reloaded once. Close the app and open it again.");for(Atomics.store(c,0,0),i({t:"stdin"});;){if(Atomics.wait(c,0,0,100),E()){f();return}if(Atomics.load(c,0)===1)break}let e=Atomics.load(c,1);return new TextDecoder().decode(A.slice(0,e))},sleep(e){p();let t=performance.now()+e*1e3;for(;;){if(E())return f(),!0;let n=t-performance.now();if(n<=0)return!1;c&&Atomics.wait(c,2,0,Math.min(n,100))}},image(e){p();let t=e.toJs();e.destroy&&e.destroy();let n=t.slice();i({t:"img",data:n},[n.buffer])},missing(e){i({t:"missing",name:e})}};async function W(e){e.sab&&(c=new Int32Array(e.sab,0,4),A=new Uint8Array(e.sab,16));let{loadPyodide:t}=await import(m+"pyodide.mjs");s=await t({indexURL:m,packageBaseUrl:m,env:{HOME:"/home/pyodide"}}),s.setStdout({write:n=>x("out",n),isatty:!0}),s.setStderr({write:n=>x("err",n),isatty:!0}),s.registerJsModule("palmleaf_js",D),e.intr&&(_=new Uint8Array(e.intr),s.setInterruptBuffer(_)),b=s.toPy({__name__:"palmleaf_boot"}),s.runPython(v,{globals:b,filename:"palmleaf_boot.py"}),i({t:"ready",version:s.runPython("import sys; sys.version.split()[0]")})}function P(e){let t="";for(let n of e.split("/").filter(Boolean))t+="/"+n,s.FS.analyzePath(t).exists||s.FS.mkdir(t)}var w=new Map;function S(e,t){for(let n of s.FS.readdir(e)){if(n==="."||n===".."||n==="__pycache__")continue;let r=e+"/"+n,o=s.FS.lstat(r);s.FS.isDir(o.mode)?(t.set(r+"/","d"),S(r,t)):s.FS.isFile(o.mode)&&t.set(r,+new Date(o.mtime)+":"+o.size)}return t}function g(e){for(let t of e.gone){let n=a+"/"+t;try{t.endsWith("/")?I(n.slice(0,-1)):s.FS.unlink(n)}catch{}}for(let t of e.files){let n=a+"/"+t.path;if(t.path.endsWith("/")){P(n);continue}P(n.slice(0,n.lastIndexOf("/"))),s.FS.writeFile(n,t.data)}w=S(a,new Map)}function I(e){for(let t of s.FS.readdir(e)){if(t==="."||t==="..")continue;let n=e+"/"+t;s.FS.isDir(s.FS.stat(n).mode)?I(n):s.FS.unlink(n)}s.FS.rmdir(e)}function L(){let e=S(a,new Map),t=[],n=[],r=[];for(let[o,k]of e)if(w.get(o)!==k){let T=o.slice(a.length+1);if(k==="d"){t.push({path:T,data:""});continue}let F=+k.split(":")[1];if(F>3e7){r.push(T);continue}let O=s.FS.readFile(o),h=O;if(F<2e6)try{h=new TextDecoder("utf-8",{fatal:!0}).decode(O),h.includes("\0")&&(h=O)}catch{}t.push({path:T,data:h})}for(let o of w.keys())e.has(o)||n.push(o.slice(a.length+1));return w=e,{files:t,gone:n,big:r}}var R=e=>{/^Loading /.test(e)&&i({t:"status",text:e.replace(/Loading (.*)/,"Loading $1")})};async function B(e){let t=b.get("needed_imports")(e);if(t){let n=[];await s.loadPackagesFromImports(t,{messageCallback:R,errorCallback:r=>n.push(r)}),n.length&&i({t:"out",parts:[["err",`Could not load a library. Connect to the internet and run again.
`]]})}}var u=e=>s.loadPackage(e,{messageCallback(){},errorCallback(){}}),d=(e,...t)=>b.get(e)(...t),U={async run(e){f(),g(e);let t=a+"/"+e.path;await B(t),i({t:"started"});let n=performance.now(),r;try{r=await d("run_file",t)}catch(o){r=-1,/KeyboardInterrupt/.test(String(o))||(r=1,x("err",new TextEncoder().encode(String(o.message||o)+`
`)))}return p(),f(),{code:r,ms:performance.now()-n,...L()}},async console(e){f(),g(e),await s.loadPackagesFromImports(e.src,{messageCallback:R}).catch(()=>{});let t=0;try{t=await d("console",e.src)}catch(n){x("err",new TextEncoder().encode(String(n.message||n)+`
`))}return p(),f(),{code:t,...L()}},async lint(e){return await u([m+"pyflakes-4.1.0-py2.py3-none-any.whl"]),JSON.parse(d("lint",e.path,e.src))},async complete(e){return await u(["jedi"]),g(e),JSON.parse(d("complete",a+"/"+e.path,e.src,e.line,e.col))},async info(e){return await u(["jedi"]),g(e),JSON.parse(d("info",a+"/"+e.path,e.src,e.line,e.col))},async tidy(e){return await u([m+"pycodestyle-2.15.0-py2.py3-none-any.whl",m+"autopep8-2.3.2-py2.py3-none-any.whl"]),d("tidy",e.src)},async install(e){await u(["micropip"]);let t=s.pyimport("micropip");try{await t.install(e.name)}finally{t.destroy()}return s.runPython("import importlib; importlib.invalidate_caches()"),!0},async packages(){return JSON.parse(d("packages"))}},C=Promise.resolve();self.onmessage=({data:e})=>{C=C.then(async()=>{if(e.t==="init"){try{await W(e)}catch(t){i({t:"fatal",text:String(t.message||t)})}return}try{i({t:"res",id:e.id,ok:!0,val:await U[e.t](e)})}catch(t){p(),i({t:"res",id:e.id,ok:!1,err:String(t.message||t)})}})};
