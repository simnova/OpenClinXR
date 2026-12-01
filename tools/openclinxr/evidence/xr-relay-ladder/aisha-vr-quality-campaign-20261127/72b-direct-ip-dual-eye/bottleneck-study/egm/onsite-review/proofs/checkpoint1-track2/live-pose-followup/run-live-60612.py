from pathlib import Path
import sys,time,json,tempfile,subprocess,threading,functools,fcntl,hashlib,signal,os,shutil,re
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
j,lane=map(Path,sys.argv[1:3])
k=j.parent
direct=True
arm=sys.argv[3]
assert arm in ('stock','wide')
marker='q72-livepose-'+str(int(time.time()));out=j/marker;out.mkdir()
m=dict(id=marker,arm=arm,origin='http://127.0.0.1:60612',provisionalDiagnostic=True,transportQualification='PENDING_DEDICATED_LINK')
def run(a,timeout=12):
 r=subprocess.run(a,capture_output=True,text=True,timeout=timeout);return dict(rc=r.returncode,out=r.stdout.strip(),err=r.stderr.strip())
def adb(*a):return run(['adb',*a],20)
def prox(a):return adb('shell','am','broadcast','-a','com.oculus.vrpowermanager.'+a)
def producer_command(binary,leaf,key,lane,marker,arm,out):
 return [str(binary),'--cert',str(leaf),'--key',str(key),'--gpu-gate',marker,
         '--lane-dir',str(lane),'--bind','192.168.2.1:4433',
         '--origin','http://127.0.0.1:60612','--pairs','900','--raster','1',
         '--bitrate-mbps','25','--yaw-cycle','0,1,-1,4,-4','--yaw-period-sec','5',
         '--frustum','1' if arm=='stock' else '2','--rate','20','--max-sec','50',
         '--jsonl',str(out/'producer.jsonl')]
def check_path(p,sha):
 with p.open('rb') as f: assert hashlib.file_digest(f,'sha256').hexdigest()==sha
fwd=None;reverse=False;reverse60612=False;enabled=False;sender=None;server=None;gate_owned=False
lock=(lane.parent/'.gpu.lock').open('a+')
try:
 fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 route=adb('shell','ip','route','get','192.168.2.1')
 wifi=adb('shell','cmd','wifi','status')
 assert re.search(r'\bdev wlan0\b.*\bsrc 192\.168\.2\.4\b',route['out']) and re.search(r'Frequency:\s*5220MHz',wifi['out'])
 m['route']=dict(quest='192.168.2.4',mac='192.168.2.1',frequencyMHz=5220)
 binary=j/'build'/'pose-producer'
 assert binary.is_file(),'live producer binary missing'
 gate=lane/'GO_GPU'
 with gate.open('x') as f:
  f.write(marker+' '+str(time.time())+'\n')
 gate_owned=True
 with tempfile.TemporaryDirectory(prefix='q72-relay-livepose-') as d:
  root=Path(d); (root/'viewer').mkdir()
  for n in ('index.html','q72-viewer.mjs','q72-wire.mjs','q72-reproject.mjs','q72-wgpu-live-probe.mjs'):
   shutil.copyfile(lane/'viewer'/n,root/'viewer'/n)
  for patch in (k/'viewer.patch',k/'projection-followup/projection-integrated.patch',j/'live-viewer.patch'):
   subprocess.run(['patch','--batch','-s','-p1','-i',str(patch)],cwd=root/'viewer',check=True,timeout=10)
  subprocess.run(['patch','--batch','-s','-p1','-i',str(k/'projection-followup/reprojection-math.patch')],cwd=root,check=True,timeout=10)
  subprocess.run(['node','--check',str(root/'viewer/q72-viewer.mjs')],check=True,timeout=10)
  leaf=root/'leaf.pem';key=root/'key.pem'
  assert run(['openssl','req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-keyout',str(key),'-out',str(leaf),'-days','2','-nodes','-subj','/CN=q72-sameorigin','-addext','subjectAltName=IP:192.168.2.1'])['rc']==0
  pin=hashlib.sha256(subprocess.check_output(['openssl','x509','-in',str(leaf),'-outform','DER'],timeout=10)).hexdigest()
  class Boot(SimpleHTTPRequestHandler):
   def log_message(self,*a):pass
   def do_GET(self):
    if direct and self.path!='/boot.html?diag='+marker:
     url=self.path.split('?',1)[0]
     if url not in ['/index.html','/q72-viewer.mjs','/q72-wire.mjs','/q72-reproject.mjs','/q72-wgpu-live-probe.mjs']:self.send_error(404);return
     body=(root/'viewer'/url.lstrip('/')).read_bytes()
     self.send_response(200);self.send_header('Content-Type','text/html' if url.endswith('.html') else 'text/javascript');self.send_header('Permissions-Policy','xr-spatial-tracking=(self)');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body);return
    if self.path!='/boot.html?diag='+marker:self.send_error(404);return
    self.send_response(200);self.send_header('Content-Type','text/html');self.end_headers();self.wfile.write(b'<!doctype html><title>Owned relay bootstrap</title>')
  server=ThreadingHTTPServer(('127.0.0.1',0),Boot)
  threading.Thread(target=server.serve_forever,daemon=True).start()
  enabled=True;m['enable']=prox('prox_close')
  adb('shell','input','keyevent','KEYCODE_WAKEUP')
  v=adb('reverse','--no-rebind','tcp:60614','tcp:'+str(server.server_port))
  if v['rc']:raise RuntimeError(v['err'])
  reverse=True
  if direct:
   v=adb('reverse','--no-rebind','tcp:60612','tcp:'+str(server.server_port))
   if v['rc']:raise RuntimeError(v['err'])
   reverse60612=True
  v=adb('forward','tcp:0','localabstract:chrome_devtools_remote')
  if v['rc'] or not v['out'].isdigit():raise RuntimeError('owned CDP map failed')
  fwd=v['out']
  boot='http://127.0.0.1:60614/boot.html?diag='+marker
  url=m['origin']+'/index.html?diag='+marker+'&outputBt709=1&livePoseProof=1'
  m['launch']=adb('shell','am','start','-W','-a','android.intent.action.VIEW','-d',"'"+boot+"'",'-p','com.oculus.browser')
  env={a:b for a,b in os.environ.items() if a not in ('BOTHY_BOARD_PAT','GODEBUG','Q72_GC_DIAGNOSTIC','QLOGDIR') and not a.startswith('Q72_DIAGNOSTIC_')}
  env.update(Q72_PACER_BUNDLE='0',Q72_SCHED_BUNDLE='0')
  env.update(Q72B_LANE_DIR=str(lane),CGO72B_ALLOW_NONLOOPBACK='1',CGO72B_ALLOW_CIDR='192.168.2.1/32')
  # exact native producer command verified by the coordinator before launch
  cmd=producer_command(binary,leaf,key,lane,marker,arm,out)
  (out/'command.json').write_text(json.dumps(cmd,indent=2)+'\n')
  with (out/'sender.stdout.log').open('w') as stdout,(out/'sender.stderr.log').open('w') as stderr:
   sender=subprocess.Popen(cmd,stdout=stdout,stderr=stderr,env=env)
   time.sleep(1.7)
   if sender.poll() is not None:raise RuntimeError('live sender exited at startup; see sender.stderr.log')
   v=run(['node',str(j/'live-60612-cdp.mjs'),fwd,str(root/'viewer'),url,boot,'https://192.168.2.1:4433/72b',pin,'http'],85)
   if not v['out']:raise RuntimeError('owned relay CDP failed: '+v['err'])
   m.update(json.loads(v['out'].splitlines()[-1]))
except Exception as e:m['error']=str(e)
finally:
 if sender and sender.poll() is None:
  sender.send_signal(signal.SIGINT)
  try:sender.wait(timeout=8)
  except subprocess.TimeoutExpired:sender.terminate();sender.wait(timeout=5)
 if fwd:m['removeForward']=adb('forward','--remove','tcp:'+fwd)
 if reverse60612 and 'tcp:60612' in adb('reverse','--list')['out'].split():m['removeReverse60612']=adb('reverse','--remove','tcp:60612')
 if reverse:m['removeReverse']=adb('reverse','--remove','tcp:60614')
 if enabled:m['restore']=prox('automation_disable')
 if server:server.shutdown();server.server_close()
 if gate_owned and gate.exists() and gate.read_text().startswith(marker+' '):gate.unlink()
 lock.close()
 (out/'result.json').write_text(json.dumps(m,indent=2)+'\n')
 print(out)
