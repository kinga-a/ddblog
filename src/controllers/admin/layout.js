import { CONFIG } from '../../config.js';
import { escapeHtml as esc } from '../../render/markdown.js';
import { avatarUrl } from '../../render/html.js';

// 后台样式在同一应用版本内也可能迭代；变更 admin.css 时更新此后缀，避免浏览器继续使用旧缓存。
const ADMIN_CSS_VERSION = `${CONFIG.VERSION}-mcp-perms1`;

/** 后台布局：导航、顶部栏、主题切换、SPA 导航、确认弹窗、提示 toast */
export function adminLayout(ctx, { title, active = '', body = '' }) {
  // 导航按「内容 / 系统」分组；撰写、创建不再各占一行菜单：
  // 顶部有全宽的「撰写文章」主按钮，管理页标题旁也有对应的新建按钮。
  const groups = [
    ['', [['', '仪表盘', 'fa-home']]],
    ['内容', [
      ['posts', '文章', 'fa-file-text'],
      ['pages', '页面', 'fa-files-o'],
      ['metas', '分类 / 标签', 'fa-folder'],
      ['comments', '评论', 'fa-comments'],
      ['uploads', '附件', 'fa-image'],
    ]],
    ['系统', [
      ['settings', '站点设置', 'fa-cog'],
      ['notifications', '消息通知', 'fa-bell'],
      ['backup', '备份恢复', 'fa-database'],
      ['trash', '回收站', 'fa-trash'],
      ['security', '安全设置', 'fa-shield'],
    ]],
  ];
  const foot = [
    ['login', '查看站点', 'fa-external-link'],
    ['logout', '退出登录', 'fa-sign-out'],
  ];
  // 编辑器传入的 active 是 post/page，高亮归到对应的管理页
  const activeKey = active === 'post' ? 'posts' : active === 'page' ? 'pages' : active;
  const renderLink = ([slug, label, icon]) => {
    const href = slug === 'login' ? '/' : `/admin/${slug}`;
    const cls = activeKey === slug ? ' class="active"' : '';
    return `<a${cls} href="${href}"><i class="fa ${icon}" aria-hidden="true"></i>${label}</a>`;
  };
  const menu =
    groups
      .map(([name, items]) => (name ? `<div class="side__group">${name}</div>` : '') + items.map(renderLink).join(''))
      .join('') +
    `<div class="side__foot">${foot.map(renderLink).join('')}</div>`;
  const blog = ctx.options.blog || {};
  const brandAvatar =
    blog.JAside_Author_Avatar ||
    avatarUrl(ctx.user?.mail || '', 44, blog.JAvatarSource || 'weavatar');
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>${title} - ${esc(ctx.options.title)}</title>
  <link rel="stylesheet" href="/usr/themes/5iblog/assets/lib/font-awesome@4.7.0/font-awesome.min.css">
  <link rel="stylesheet" href="/usr/themes/5iblog/assets/css/admin.css?v=${ADMIN_CSS_VERSION}">
  <link rel="icon" href="${esc(ctx.options.blog?.JFavicon || '/usr/themes/5iblog/assets/img/favicon.ico')}">
  <meta name="color-scheme" content="light dark">
  <style>html.restoring-scroll body{visibility:hidden}</style>
  <script>try{var y=sessionStorage.getItem('admin-scroll:'+location.pathname);if(y!==null)document.documentElement.classList.add('restoring-scroll');}catch(e){}</script>
</head><body>
  <a class="skip-link" href="#main">跳到主要内容</a>
  <button class="burger" type="button" aria-label="切换导航" aria-expanded="false" aria-controls="admin-side">
    <i class="fa fa-bars" aria-hidden="true"></i>
  </button>
  <button class="admin-theme-toggle" type="button" aria-label="切换深色模式" title="切换深色模式">
    <i class="fa fa-moon-o" aria-hidden="true"></i>
  </button>
  <div class="scrim"></div>
  <div class="layout">
    <nav class="side" id="admin-side">
      <div class="brand">
        <span class="brand__line">
          <span class="brand__mark" aria-hidden="true"><img src="${esc(brandAvatar)}" alt="" width="28" height="28" loading="lazy" decoding="async"></span>
          <span class="brand__text">${esc(ctx.options.title)}</span>
        </span>
        <small>5iblog v${CONFIG.VERSION}</small>
      </div>
      ${menu}
    </nav>
    <main class="main" id="main">
      <div class="topbar">
        <nav class="crumbs" aria-label="面包屑">
          <a href="/admin">工作台</a>
          <i class="fa fa-angle-right" aria-hidden="true"></i>
          <span aria-current="page">${esc(title)}</span>
        </nav>
      </div>
      ${body}
    </main>
  </div>
  <div class="ui-modal" role="dialog" aria-modal="true" aria-labelledby="ui-modal-msg" hidden>
    <div class="ui-modal__card">
      <p class="ui-modal__msg" id="ui-modal-msg"></p>
      <div class="ui-modal__actions">
        <button type="button" class="btn" data-ui-cancel>取消</button>
        <button type="button" class="btn danger" data-ui-ok>确定</button>
      </div>
    </div>
  </div>
  <script>
  (function(){
    var side=document.getElementById('admin-side'),scrim=document.querySelector('.scrim'),
        burger=document.querySelector('.burger');
    function setOpen(on){
      if(!side||!burger) return;
      side.classList.toggle('is-open',on);
      scrim.classList.toggle('is-open',on);
      burger.setAttribute('aria-expanded',on?'true':'false');
    }
    if(side&&burger){
      burger.addEventListener('click',function(){setOpen(!side.classList.contains('is-open'));});
      scrim.addEventListener('click',function(){setOpen(false);});
      document.addEventListener('keydown',function(e){if(e.key==='Escape')setOpen(false);});
      side.addEventListener('click',function(e){if(e.target.closest('a'))setOpen(false);});
    }

    var themeBtn=document.querySelector('.admin-theme-toggle');
    var rootEl=document.documentElement;
    function paintThemeBtn(){
      if(!themeBtn) return;
      var dark=rootEl.getAttribute('data-admin-theme')==='dark';
      themeBtn.innerHTML='<i class="fa '+(dark?'fa-sun-o':'fa-moon-o')+'" aria-hidden="true"></i>';
      themeBtn.setAttribute('aria-label', dark?'切换浅色模式':'切换深色模式');
      themeBtn.setAttribute('title', dark?'切换浅色模式':'切换深色模式');
      themeBtn.setAttribute('aria-pressed', dark?'true':'false');
    }
    paintThemeBtn();
    if(themeBtn){
      themeBtn.addEventListener('click',function(){
        rootEl.classList.add('theme-transition');
        setTimeout(function(){rootEl.classList.remove('theme-transition');},360);
        var next=rootEl.getAttribute('data-admin-theme')==='dark'?'light':'dark';
        rootEl.setAttribute('data-admin-theme',next);
        try{localStorage.setItem('admin-theme',next);}catch(e){}
        paintThemeBtn();
      });
    }

    // 无障碍：把控件与同容器内相邻的 label 关联；没有 label 时用 placeholder 兜底
    function linkLabels(root){
      var scope=root||document,seq=0;
      var fields=scope.querySelectorAll('input:not([type=hidden]),select,textarea');
      for(var i=0;i<fields.length;i++){
        var el=fields[i];
        if(el.type==='submit'||el.type==='button'||el.type==='reset') continue;
        if(el.labels&&el.labels.length) continue;
        if(el.getAttribute('aria-label')||el.getAttribute('aria-labelledby')) continue;
        var host=el.parentElement;
        var lab=host&&host.tagName==='LABEL'?host:(host&&host.querySelector(':scope > label'));
        if(!lab){
          var item=el.closest('.item,.field');
          if(item) lab=item.querySelector(':scope > label');
        }
        var id=el.id||('a11y-field-'+(++seq));
        el.id=id;
        if(lab){lab.htmlFor=id;continue;}
        var ph=(el.getAttribute('placeholder')||'').replace(/（[^）]*）/g,'').trim();
        if(ph) el.setAttribute('aria-label',ph);
      }
    }
    linkLabels(document);

    // 移动端软键盘：输入聚焦时隐藏悬浮保存栏，避免压住当前输入框
    var syncTypingState=function(){
      if(!window.matchMedia||!window.matchMedia('(max-width: 760px)').matches) return;
      var el=document.activeElement;
      var typing=!!(el&&el.closest&&el.closest('input,textarea,select'));
      document.body.classList.toggle('is-typing',typing);
    };
    document.addEventListener('focusin',syncTypingState);
    document.addEventListener('focusout',function(){setTimeout(syncTypingState,0);});

    var reduce=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var main=document.querySelector('.main');
    var layoutEl=document.querySelector('.layout');

    // 未保存修改保护：编辑器/设置页有改动时，拦截 SPA 导航
    var dirty=false;
    if(main){
      var markDirty=function(e){
        var t=e.target;
        if(t&&t.closest&&t.closest('form[action="/admin/post"],form[action="/admin/settings"],form[action="/admin/notifications"]')) dirty=true;
      };
      main.addEventListener('input',markDirty);
      main.addEventListener('change',markDirty);
      main.addEventListener('submit',function(){dirty=false;});
    }

    function enhance(){
      if(reduce||!main) return;
      var items=main.querySelectorAll(':scope > h1, :scope > h2, :scope > .msg, :scope > .card, :scope > .dash-hero, .dash-stats > .stat, .dash-grid > *');
      for(var i=0;i<items.length;i++) items[i].style.setProperty('--enter-delay',(i*45)+'ms');
      var bars=main.querySelectorAll('.dash-bar__track i');
      for(var b=0;b<bars.length;b++) bars[b].style.setProperty('--enter-delay',(150+b*70)+'ms');
      var nums=main.querySelectorAll('.stat .num');
      for(var n=0;n<nums.length;n++) (function(el){
        var target=parseInt(el.textContent.replace(/[^0-9]/g,''),10);
        if(!isFinite(target)||target<=0) return;
        var start=performance.now();
        el.textContent='0';
        requestAnimationFrame(function tick(now){
          var p=Math.min(1,(now-start)/520);
          var eased=1-Math.pow(1-p,3);
          el.textContent=Math.round(target*eased);
          if(p<1) requestAnimationFrame(tick);
        });
      })(nums[n]);
    }
    enhance();

    function isAdminHref(href){
      return !!href && href.charAt(0)==='/' && href.indexOf('//')!==0
        && href.indexOf('/admin')===0
        && href.indexOf('/admin/login')!==0
        && href.indexOf('/admin/logout')!==0;
    }

    function syncSide(doc){
      var next=doc.querySelector('#admin-side');
      if(!next||!side) return;
      var links=side.querySelectorAll('a'),nextLinks=next.querySelectorAll('a');
      for(var i=0;i<links.length;i++){
        if(nextLinks[i]) links[i].classList.toggle('active',nextLinks[i].classList.contains('active'));
      }
    }

    // 局部替换后重新执行页面内的脚本（如 Markdown 工具栏）
    function runScripts(container){
      // 清掉上次导航注入的脚本标签，避免反复进入编辑页时重复初始化
      var stale=document.querySelectorAll('script[data-spa-script]');
      for(var s=0;s<stale.length;s++) stale[s].remove();
      var scripts=container.querySelectorAll('script');
      for(var i=0;i<scripts.length;i++){
        var old=scripts[i],el=document.createElement('script');
        for(var j=0;j<old.attributes.length;j++) el.setAttribute(old.attributes[j].name,old.attributes[j].value);
        el.async=false;
        el.setAttribute('data-spa-script','1');
        el.text=old.textContent;
        document.body.appendChild(el);
      }
    }

    function navigate(href,push){
      if(!dirty){ navigateNow(href,push); return; }
      uiConfirm('有未保存的修改，离开将丢失。').then(function(ok){
        if(ok){ dirty=false; navigateNow(href,push); }
      });
    }

    function navigateNow(href,push){
      if(!main){ location.href=href; return; }
      var skeleton=document.createElement('div');
      skeleton.className='admin-skeleton';
      skeleton.innerHTML='<div class="sk sk-title"></div><div class="sk-grid"><div class="sk sk-card"></div><div class="sk sk-card"></div><div class="sk sk-card"></div><div class="sk sk-card"></div></div><div class="sk-list"><div class="sk sk-line" style="width:94%"></div><div class="sk sk-line" style="width:78%"></div><div class="sk sk-line" style="width:88%"></div><div class="sk sk-line" style="width:66%"></div><div class="sk sk-line" style="width:82%"></div><div class="sk sk-line" style="width:74%"></div></div>';
      main.appendChild(skeleton);
      var skTimer=setTimeout(function(){skeleton.classList.add('is-visible');},120);
      layoutEl.classList.add('is-loading');
      fetch(href,{headers:{'X-Requested-With':'admin-nav'},credentials:'same-origin'})
        .then(function(res){
          if(res.redirected&&res.url.indexOf('/admin/login')>=0){location.href=res.url;throw new Error('login');}
          if(!res.ok) throw new Error('HTTP '+res.status);
          return res.text();
        })
        .then(function(html){
          var doc=new DOMParser().parseFromString(html,'text/html');
          var next=doc.querySelector('.main');
          if(!next) throw new Error('no main');
          clearTimeout(skTimer);
          main.innerHTML=next.innerHTML;
          dirty=false;
          // SPA 换页后重新关联表单标签
          linkLabels(main);
          // 编辑器全屏会给 body/html 上 overflow:hidden 的滚动锁，SPA 换页把编辑器
          // 直接换掉时锁不会自己解开（列表页会滑不动），换页后统一清掉
          document.body.style.overflow='';
          document.documentElement.style.overflow='';
          uiConfirmClose(false);
          runScripts(next);
          document.title=doc.title;
          syncSide(doc);
          if(push) history.pushState({admin:1},'',href);
          if(reduce) window.scrollTo(0,0); else window.scrollTo({top:0,behavior:'smooth'});
          enhance();
        })
        .catch(function(){ clearTimeout(skTimer); location.href=href; })
        .finally(function(){
          clearTimeout(skTimer);
          layoutEl.classList.remove('is-loading');
        });
    }

    function markFormLoading(form){
      var btn=form.querySelector('button[type="submit"]:not([disabled])');
      if(btn){btn.classList.add('is-loading');btn.disabled=true;}
    }
    // 下载型表单（导出备份）：点击后按钮转圈，文件保存到本地后立即复位。
    // 直接提交不会触发页面跳转，全局 loading 会永远停在转圈状态。
    function startDownload(form){
      var btn=form.querySelector('button[type="submit"]');
      var reset=function(){ if(btn){btn.classList.remove('is-loading');btn.disabled=false;} };
      if(btn){btn.classList.add('is-loading');btn.disabled=true;}
      fetch(form.action,{method:'POST',body:new FormData(form),credentials:'same-origin'})
        .then(function(res){
          if(!res.ok) throw new Error('HTTP '+res.status);
          var cd=res.headers.get('Content-Disposition')||'';
          var m=cd.match(/filename="?([^";]+)"?/);
          var name=m?m[1]:'5iblog-backup.json';
          return res.blob().then(function(blob){return {blob:blob,name:name};});
        })
        .then(function(r){
          var url=URL.createObjectURL(r.blob);
          var a=document.createElement('a');
          a.href=url; a.download=r.name; a.style.display='none';
          document.body.appendChild(a); a.click();
          setTimeout(function(){a.remove();URL.revokeObjectURL(url);},1500);
          showToast('ok','备份已开始下载');
        })
        .catch(function(err){
          showToast('err','导出失败：'+(err&&err.message?err.message:'请重试'));
        })
        .finally(reset);
    }
    // 普通表单统一加载态；确认弹窗、压缩上传与文件下载表单自行处理，
    // 避免取消确认或下载完成后按钮一直转圈
    document.addEventListener('submit',function(e){
      var form=e.target;
      if(!form||form.tagName!=='FORM') return;
      if(e.defaultPrevented||form.dataset.loading) return;
      if(form.hasAttribute('data-download')){ e.preventDefault(); startDownload(form); return; }
      if(form.hasAttribute('data-confirm')||form.hasAttribute('data-compress-upload')||form.hasAttribute('data-no-loading')) return;
      form.dataset.loading='1';
      setTimeout(function(){markFormLoading(form);},0);
    });

    // 自定义确认弹窗：表单带 data-confirm 时先拦下提交，弹窗确认后才放行
    // （替代原生 confirm()，样式与后台统一；全站删除/恢复/清空等危险操作都走它）
    var uiModal=document.querySelector('.ui-modal');
    var uiConfirmResolve=null;
    var modalLastFocus=null;
    function modalBackground(){
      return [
        document.querySelector('.layout'),
        document.querySelector('.burger'),
        document.querySelector('.admin-theme-toggle'),
        document.querySelector('.skip-link'),
        document.querySelector('.scrim')
      ];
    }
    function setModalInert(on){
      var els=modalBackground();
      for(var i=0;i<els.length;i++){
        if(!els[i]) continue;
        if(on) els[i].setAttribute('inert','');
        else els[i].removeAttribute('inert');
      }
    }
    function uiConfirm(msg){
      return new Promise(function(resolve){
        uiConfirmResolve=resolve;
        modalLastFocus=document.activeElement;
        uiModal.querySelector('.ui-modal__msg').textContent=msg;
        uiModal.hidden=false;
        requestAnimationFrame(function(){uiModal.classList.add('is-open');});
        document.body.classList.add('ui-modal-open');
        setModalInert(true);
        uiModal.querySelector('[data-ui-cancel]').focus();
      });
    }
    function uiConfirmClose(ok){
      if(!uiModal||uiModal.hidden) return;
      uiModal.classList.remove('is-open');
      uiModal.hidden=true;
      document.body.classList.remove('ui-modal-open');
      setModalInert(false);
      if(modalLastFocus&&modalLastFocus.focus) modalLastFocus.focus();
      if(uiConfirmResolve){var done=uiConfirmResolve;uiConfirmResolve=null;done(ok);}
    }
    if(uiModal){
      uiModal.addEventListener('click',function(e){
        if(e.target===uiModal||e.target.closest('[data-ui-cancel]')) uiConfirmClose(false);
        else if(e.target.closest('[data-ui-ok]')) uiConfirmClose(true);
      });
      // 弹窗内 Tab 循环，避免焦点跑到背景
      uiModal.addEventListener('keydown',function(e){
        if(e.key!=='Tab') return;
        var items=uiModal.querySelectorAll('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])');
        if(!items.length) return;
        var first=items[0],last=items[items.length-1];
        if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
        else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
      });
      document.addEventListener('keydown',function(e){
        if(e.key==='Escape'&&!uiModal.hidden) uiConfirmClose(false);
      });
      document.addEventListener('submit',function(e){
        var form=e.target;
        var msg=form.getAttribute&&form.getAttribute('data-confirm');
        if(!msg||form.dataset.confirmed) return;
        e.preventDefault();
        uiConfirm(msg).then(function(ok){
          if(ok){markFormLoading(form);form.dataset.confirmed='1';form.submit();}
        });
      });
    }

    // MCP 令牌：显示/隐藏 与 复制（事件委托，兼容 SPA 局部刷新）
    document.addEventListener('click',function(e){
      var el=e.target;
      if(!el||!el.closest) return;

      var reveal=el.closest('[data-mcp-reveal]');
      if(reveal){
        var box=reveal.closest('.mcp-token');
        var code=box&&box.querySelector('code');
        if(!code) return;
        var shown=code.getAttribute('data-shown')==='1';
        code.textContent=shown?code.getAttribute('data-mask'):code.getAttribute('data-token');
        code.setAttribute('data-shown',shown?'0':'1');
        reveal.textContent=shown?'显示':'隐藏';
        return;
      }

      var addBtn=el.closest('[data-mcp-add]');
      if(addBtn){
        var panel=document.getElementById('mcp-add-form');
        if(!panel) return;
        var willOpen=panel.hasAttribute('hidden');
        if(willOpen){panel.removeAttribute('hidden');}else{panel.setAttribute('hidden','');}
        addBtn.textContent=willOpen?'取消':'新增令牌';
        if(willOpen){
          var first=panel.querySelector('input[name="name"]');
          if(first) first.focus();
        }
        return;
      }

      var copy=el.closest('[data-copy]');
      if(!copy) return;
      var text=copy.getAttribute('data-copy')||'';
      function done(){
        var old=copy.textContent;
        copy.textContent='已复制';
        setTimeout(function(){copy.textContent=old;},1200);
      }
      function fallback(){
        var ta=document.createElement('textarea');
        ta.value=text;ta.style.position='fixed';ta.style.top='-1000px';ta.style.opacity='0';
        document.body.appendChild(ta);ta.select();
        try{document.execCommand('copy');done();}catch(err){copy.textContent='复制失败';}
        document.body.removeChild(ta);
      }
      if(navigator.clipboard&&window.isSecureContext){
        navigator.clipboard.writeText(text).then(done,fallback);
      }else{
        fallback();
      }
    });

    // 附件上传前在浏览器端压缩图片：服务器有 950KB 上限，手机原图动辄几 MB 会被直接拒绝；
    // 先压到最长边 1920px 的 WebP（质量 0.85）再传，既能过限、也省存储与读者流量。
    // 只处理 JPEG/PNG/WebP 且 ≥200KB 的图，压完反而更大、或浏览器不支持时原样上传。
    async function compressImageFile(file){
      if(!file||!/^image\\/(jpeg|png|webp)$/.test(file.type)||file.size<200*1024) return file;
      try{
        var bmp=await createImageBitmap(file);
        var scale=Math.min(1,1920/Math.max(bmp.width,bmp.height));
        var canvas=document.createElement('canvas');
        canvas.width=Math.max(1,Math.round(bmp.width*scale));
        canvas.height=Math.max(1,Math.round(bmp.height*scale));
        canvas.getContext('2d').drawImage(bmp,0,0,canvas.width,canvas.height);
        var blob=await new Promise(function(r){canvas.toBlob(r,'image/webp',0.85);});
        if(!blob||blob.size>=file.size) return file;
        return new File([blob],file.name.replace(/\\.[^.]+$/,'')+'.webp',{type:'image/webp'});
      }catch(err){ return file; }
    }
    window.compressImageFile=compressImageFile;
    document.addEventListener('submit',function(e){
      var form=e.target.closest?e.target.closest('form[data-compress-upload]'):null;
      if(!form||form.dataset.compressing) return;
      var input=form.querySelector('input[type="file"][name="file"]');
      if(!input||!input.files||!input.files.length) return;
      e.preventDefault();
      form.dataset.compressing='1';
      var btn=form.querySelector('button[type="submit"]');
      if(btn){markFormLoading(form);}
      var prog=document.createElement('div');
      prog.className='upload-progress';
      prog.innerHTML='<i></i>';
      form.appendChild(prog);
      compressImageFile(input.files[0]).then(function(file){
        var fd=new FormData();
        fd.append('file',file);
        return fetch(form.action,{method:'POST',body:fd,credentials:'same-origin'});
      }).then(function(res){
        window.location.href=res.url||'/admin/uploads';
      }).catch(function(){
        delete form.dataset.compressing;
        if(btn){btn.disabled=false;btn.classList.remove('is-loading');}
        if(prog.parentNode) prog.parentNode.removeChild(prog);
        form.submit();
      });
    });

    document.addEventListener('click',function(e){
      if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey) return;
      var a=e.target.closest('a');
      if(!a||a.target==='_blank'||a.hasAttribute('download')) return;
      var href=a.getAttribute('href');
      if(!isAdminHref(href)) return;
      if(href===location.pathname+location.search){e.preventDefault();return;}
      e.preventDefault();
      if(a.closest('.side')) setOpen(false);
      navigate(href,true);
    });
    window.addEventListener('popstate',function(){navigateNow(location.pathname+location.search,false);});
    history.replaceState({admin:1},'');

    function showToast(type, text){
      var old=document.querySelectorAll('.flash-toast');
      for(var i=0;i<old.length;i++) old[i].remove();
      var listErr=document.querySelector('[data-webdav-list-error]');
      if(listErr) listErr.remove();
      var el=document.createElement('div');
      el.className='msg '+(type==='err'?'err':'ok')+' flash-toast';
      el.setAttribute('role', type==='err'?'alert':'status');
      el.textContent=text;
      document.body.appendChild(el);
      setTimeout(function(){el.classList.add('is-hide');setTimeout(function(){if(el.parentNode)el.remove();},220);},5200);
    }
    // 提示条升级为固定 toast：长页面滚到 WebDAV 等区域后仍能看到
    var flash=document.querySelector('.flash-toast');
    if(flash){
      var listErr=document.querySelector('[data-webdav-list-error]');
      if(listErr) listErr.remove();
      document.body.appendChild(flash);
      var hideFlash=function(){flash.classList.add('is-hide');setTimeout(function(){if(flash.parentNode)flash.remove();},220);};
      flash.addEventListener('click',hideFlash);
      setTimeout(hideFlash,5200);
    }
    // 同一后台页面整页刷新后恢复滚动位置；避免保存 WebDAV/设置后跳回顶部
    try{
      var scrollKey='admin-scroll:'+location.pathname;
      var savedY=sessionStorage.getItem(scrollKey);
      if(savedY!==null){
        sessionStorage.removeItem(scrollKey);
        var restoreY=Math.max(0,Number(savedY)||0);
        // 同步恢复，并在下一帧校正；恢复前 body 由 restoring-scroll 隐藏，避免先闪到顶部
        window.scrollTo(0,restoreY);
        requestAnimationFrame(function(){
          window.scrollTo(0,restoreY);
          document.documentElement.classList.remove('restoring-scroll');
        });
      } else {
        document.documentElement.classList.remove('restoring-scroll');
      }
      history.scrollRestoration='manual';
      var saveScroll=function(){try{sessionStorage.setItem(scrollKey,String(window.scrollY));}catch(e){}};
      window.addEventListener('pagehide',saveScroll);
      document.addEventListener('submit',saveScroll,true);
      if(/[?&](ok|err|msg)=/.test(location.search)) history.replaceState(history.state,'',location.pathname+location.hash);
    }catch(e){}

    // WebDAV 测试连接：fetch 提交，不整页刷新，滚动位置完全不动
    document.addEventListener('click',function(e){
      var btn=e.target.closest&&e.target.closest('button[name="op"][value="webdav-test"]');
      if(!btn) return;
      var form=btn.closest('form');
      if(!form) return;
      e.preventDefault();
      if(btn.disabled) return;
      var oldText=btn.textContent;
      btn.disabled=true;
      btn.textContent='测试中…';
      var fd=new FormData(form);
      fd.set('op','webdav-test');
      fetch(form.action||'/admin/backup',{method:'POST',body:fd,credentials:'same-origin',redirect:'follow'})
        .then(function(res){
          var u;
          try{u=new URL(res.url,location.origin);}catch(err){u=new URL('/admin/backup',location.origin);}
          var ok=u.searchParams.get('ok'), err=u.searchParams.get('err');
          if(!res.ok) showToast('err','测试失败（HTTP '+res.status+'）');
          else if(err) showToast('err',err);
          else if(ok) showToast('ok',ok);
          else showToast('err','未收到测试结果，请查看日志');
        })
        .catch(function(){showToast('err','测试请求失败，请检查网络');})
        .finally(function(){btn.disabled=false;btn.textContent=oldText;});
    },true);
  })();
  </script>
</body></html>`;
}
