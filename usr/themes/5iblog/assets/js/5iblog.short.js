/* 获取直属子元素 */
function getChildren(el, className) {
	for (let item of el.children) if (item.className === className) return item;
	return null;
}

/* 短代码属性来自文章内容，必须做输出编码、URL 协议与 CSS 值白名单 */
function escHtml(v) {
	return String(v == null ? '' : v).replace(/[&<>"']/g, c =>
		({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
	);
}
function safeUrl(v) {
	try {
		const u = new URL(String(v == null ? '' : v), window.location.origin);
		return /^https?:$/.test(u.protocol) ? u.href : '#';
	} catch {
		return '#';
	}
}
function safeCss(v, fallback) {
	const s = String(v == null ? '' : v).trim();
	return /^[#a-zA-Z0-9(),.%\s-]{1,60}$/.test(s) ? s : fallback;
}
function parseAttrs(input, allowed) {
	const out = {};
	const re = /([a-zA-Z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
	let m;
	while ((m = re.exec(String(input || '')))) {
		const key = m[1].toLowerCase();
		if (allowed.indexOf(key) === -1) continue;
		out[key] = m[2] !== undefined ? m[2] : m[3];
	}
	if (allowed.indexOf('open') !== -1 && /\bopen\b/.test(String(input || ''))) out.open = '1';
	return out;
}

document.addEventListener('DOMContentLoaded', () => {
	$('.blog_detail__article p:empty').remove();

	customElements.define(
		'blog-mtitle',
		class BlogMtitle extends HTMLElement {
			constructor() {
				super();
				this.innerHTML = `
				<span class="blog_mtitle">
					<span class="blog_mtitle__text">
						${escHtml(this.getAttribute('title') || '默认标题')}
					</span>
				</span>
			`;
			}
		}
	);

	customElements.define(
		'blog-mp3',
		class BlogMp3 extends HTMLElement {
			constructor() {
				super();
				const mp3Url = this.getAttribute('url') || '';
				const mp3Cover = this.getAttribute('cover') || '';
				this.options = {
					name: String(this.getAttribute('name') || '').slice(0, 120),
					url: mp3Url ? safeUrl(mp3Url) : '',
					theme: safeCss(this.getAttribute('theme'), '#1989fa'),
					cover: mp3Cover ? safeUrl(mp3Cover) : '',
					autoplay: this.getAttribute('autoplay') ? true : false
				};
				this.render();
			}
			render() {
				if (!this.options.url) return (this.innerHTML = '音频地址未填写！');
				this.innerHTML = '<span style="display: block" class="_content"></span>';
				new APlayer({
					container: getChildren(this, '_content'),
					theme: this.options.theme,
					autoplay: this.options.autoplay,
					audio: [
						{
							url: this.options.url,
							name: this.options.name,
							cover: this.options.cover
						}
					]
				});
			}
		}
	);

	customElements.define(
		'blog-music',
		class BlogMusic extends HTMLElement {
			constructor() {
				super();
				this.options = {
					id: /^[A-Za-z0-9_-]{1,50}$/.test(this.getAttribute('id') || '') ? this.getAttribute('id') : '',
					color: safeCss(this.getAttribute('color'), '#1989fa'),
					autoplay: this.getAttribute('autoplay') ? true : false
				};
				this.render();
			}
			render() {
				if (!this.options.id) return (this.innerHTML = '网易云歌曲ID未填写！');
				this.innerHTML = '<span style="display: block" class="_content"></span>';
				fetch('https://www.vvhan.com/usr/themes/Blog/NeteaseCloudMusicApi.php?id=' + this.options.id).then(async response => {
					const audio = await response.json();
					new APlayer({
						container: getChildren(this, '_content'),
						lrcType: 1,
						theme: this.options.color,
						autoplay: this.options.autoplay,
						audio
					});
				});
			}
		}
	);

	customElements.define(
		'blog-mlist',
		class BlogMlist extends HTMLElement {
			constructor() {
				super();
				this.options = {
					id: /^[A-Za-z0-9_-]{1,50}$/.test(this.getAttribute('id') || '') ? this.getAttribute('id') : '',
					color: safeCss(this.getAttribute('color'), '#1989fa'),
					autoplay: this.getAttribute('autoplay') ? true : false
				};
				this.render();
			}
			render() {
				if (!this.options.id) return (this.innerHTML = '网易云歌单ID未填写！');
				this.innerHTML = '<span style="display: block" class="_content"></span>';
				fetch('https://api.i-meto.com/meting/api?server=netease&type=playlist&id=' + this.options.id).then(async response => {
					const audio = await response.json();
					new APlayer({
						container: getChildren(this, '_content'),
						lrcType: 3,
						theme: this.options.color,
						autoplay: this.options.autoplay,
						audio
					});
				});
			}
		}
	);

	customElements.define(
		'blog-abtn',
		class BlogAbtn extends HTMLElement {
			constructor() {
				super();
				this.options = {
					icon: this.getAttribute('icon') || '',
					color: this.getAttribute('color') || '#ff6800',
					href: this.getAttribute('href') || '#',
					radius: this.getAttribute('radius') || '17.5px',
					content: this.getAttribute('content') || '多彩按钮'
				};
				this.innerHTML = `
                    <a class="blog_abtn" style="background: ${safeCss(this.options.color, '#ff6800')}; border-radius: ${safeCss(this.options.radius, '17.5px')}" href="${escHtml(safeUrl(this.options.href))}" target="_blank" rel="noopener noreferrer nofollow">
                        <span class="blog_abtn__icon">
                            <i class="${escHtml(this.options.icon)} fa"></i>
                        </span>
                        <span class="blog_abtn__content">
                            ${escHtml(this.options.content)}
                        </span>
                    </a>
                `;
			}
		}
	);

	customElements.define(
		'blog-anote',
		class BlogAnote extends HTMLElement {
			constructor() {
				super();
				this.options = {
					icon: this.getAttribute('icon') || 'fa-download',
					href: this.getAttribute('href') || '#',
					type: /^secondary$|^success$|^warning$|^error$|^info$/.test(this.getAttribute('type')) ? this.getAttribute('type') : 'secondary',
					content: this.getAttribute('content') || '标签按钮'
				};
				this.innerHTML = `
					<a class="blog_anote ${escHtml(this.options.type)}" href="${escHtml(safeUrl(this.options.href))}" target="_blank" rel="noopener noreferrer nofollow">
						<span class="blog_anote__icon">
							<i class="fa ${escHtml(this.options.icon)}"></i>
						</span>
						<span class="blog_anote__content">
							${escHtml(this.options.content)}
						</span>
					</a>
				`;
			}
		}
	);

	customElements.define(
		'blog-dotted',
		class BlogDotted extends HTMLElement {
			constructor() {
				super();
				this.startColor = safeCss(this.getAttribute('startColor'), '#ff6c6c');
				this.endColor = safeCss(this.getAttribute('endColor'), '#1989fa');
				this.innerHTML = `
					<span class="blog_dotted" style="background-image: repeating-linear-gradient(-45deg, ${this.startColor} 0, ${this.startColor} 20%, transparent 0, transparent 25%, ${this.endColor} 0, ${this.endColor} 45%, transparent 0, transparent 50%)"></span>
				`;
			}
		}
	);

	customElements.define(
		'blog-cloud',
		class BlogCloud extends HTMLElement {
			constructor() {
				super();
				this.options = {
					type: /^[a-z0-9]+$/i.test(this.getAttribute('type') || '') ? this.getAttribute('type') : 'default',
					title: this.getAttribute('title') || '默认标题',
					url: this.getAttribute('url'),
					password: this.getAttribute('password')
				};
				const type = {
					default: '默认网盘',
					360: '360网盘',
					bd: '百度网盘',
					ty: '天翼网盘',
					ct: '城通网盘',
					wy: '微云网盘',
					github: 'Github仓库',
					lz: '蓝奏云网盘'
				};
				this.innerHTML = `
					<span class="blog_cloud">
						<div class="blog_cloud__logo _${escHtml(this.options.type)}"></div>
						<div class="blog_cloud__describe">
							<div class="blog_cloud__describe-title">${escHtml(this.options.title)}</div>
							<div class="blog_cloud__describe-type">来源：${escHtml(type[this.options.type] || '默认网盘')}${this.options.password ? ' | 提取码：' + escHtml(this.options.password) : ''}</div>
						</div>
						<a class="blog_cloud__btn" href="${escHtml(safeUrl(this.options.url))}" target="_blank" rel="noopener noreferrer nofollow">
							<i class="fa fa-download"></i>
						</a>
					</span>
				`;
			}
		}
	);

	customElements.define(
		'blog-hide',
		class BlogHide extends HTMLElement {
			constructor() {
				super();
				this.render();
			}
			render() {
				this.innerHTML = '<span class="blog_hide">此处内容作者设置了 <i class="blog_hide__button">回复</i> 可见</span>';
				this.$button = this.querySelector('.blog_hide__button');
				const $comment = document.querySelector('.blog_comment');
				const $header = document.querySelector('.blog_header');
				if (!$comment || !$header) return;
				this.$button.addEventListener('click', () => {
					const top = $comment.offsetTop - $header.offsetHeight - 15;
					window.scrollTo({ top, behavior: 'smooth' });
				});
			}
		}
	);

	customElements.define(
		'blog-card-default',
		class BlogCardDefault extends HTMLElement {
			constructor() {
				super();
				const _temp = getChildren(this, '_temp');
				this.options = {
					width: this.getAttribute('width') || '100%',
					label: this.getAttribute('label') || '卡片标题',
					content: _temp.innerHTML.trim().replace(/^(<br>)|(<br>)$/g, '') || '卡片内容'
				};
				const htmlStr = `
				<div class="blog_card__default" style="width: ${safeCss(this.options.width, '100%')}">
					<div class="blog_card__default-title">${escHtml(this.options.label)}</div>
					<div class="blog_card__default-content">${this.options.content}</div>
				</div>
			`;
				if (getChildren(this, '_content')) {
					getChildren(this, '_content').innerHTML = htmlStr;
				} else {
					const span = document.createElement('span');
					span.style.display = 'block';
					span.className = '_content';
					span.innerHTML = htmlStr;
					this.appendChild(span);
				}
			}
		}
	);

	customElements.define(
		'blog-message',
		class BlogMessage extends HTMLElement {
			constructor() {
				super();
				this.options = {
					type: /^success$|^info$|^warning$|^error$/.test(this.getAttribute('type')) ? this.getAttribute('type') : 'info',
					content: this.getAttribute('content') || '消息内容'
				};
				this.innerHTML = `
					<span class="blog_message ${escHtml(this.options.type)}">
						<span class="blog_message__icon"></span>
						<span class="blog_message__content">${escHtml(this.options.content)}</span>
					</span>
				`;
			}
		}
	);

	customElements.define(
		'blog-progress',
		class BlogProgress extends HTMLElement {
			constructor() {
				super();
				this.options = {
					percentage: /^\d{1,3}%$/.test(this.getAttribute('percentage')) ? this.getAttribute('percentage') : '50%',
					color: this.getAttribute('color') || '#ff6c6c'
				};
				this.innerHTML = `
				<span class="blog_progress">
					<div class="blog_progress__strip">
						<div class="blog_progress__strip-percent" style="width: ${this.options.percentage}; background: ${safeCss(this.options.color, '#ff6c6c')};"></div>
					</div>
					<div class="blog_progress__percentage">${this.options.percentage}</div>
				</span>
			`;
			}
		}
	);

	customElements.define(
		'blog-callout',
		class BlogCallout extends HTMLElement {
			constructor() {
				super();
				const _temp = getChildren(this, '_temp');
				this.options = {
					color: this.getAttribute('color') || '#f0ad4e',
					content: _temp.innerHTML.trim().replace(/^(<br>)|(<br>)$/g, '') || '标注内容'
				};
				const htmlStr = `
					<div class="blog_callout" style="border-left-color: ${safeCss(this.options.color, '#f0ad4e')};">
						${this.options.content}
					</div>
				`;
				if (getChildren(this, '_content')) {
					getChildren(this, '_content').innerHTML = htmlStr;
				} else {
					const span = document.createElement('span');
					span.style.display = 'block';
					span.className = '_content';
					span.innerHTML = htmlStr;
					this.appendChild(span);
				}
			}
		}
	);

	customElements.define(
		'blog-card-describe',
		class BlogCardDescribe extends HTMLElement {
			constructor() {
				super();
				const _temp = getChildren(this, '_temp');
				this.options = {
					title: this.getAttribute('title') || '卡片描述',
					content: _temp.innerHTML.trim().replace(/^(<br>)|(<br>)$/g, '') || '卡片内容'
				};
				const htmlStr = `
					<div class="blog_card__describe">
						<div class="blog_card__describe-title">${escHtml(this.options.title)}</div>
						<div class="blog_card__describe-content">${this.options.content}</div>
					</div>
				`;
				if (getChildren(this, '_content')) {
					getChildren(this, '_content').innerHTML = htmlStr;
				} else {
					const span = document.createElement('span');
					span.style.display = 'block';
					span.className = '_content';
					span.innerHTML = htmlStr;
					this.appendChild(span);
				}
			}
		}
	);

	customElements.define(
		'blog-card-list',
		class BlogCardList extends HTMLElement {
			constructor() {
				super();
				const _temp = getChildren(this, '_temp');
				let _innerHTML = _temp.innerHTML.trim().replace(/^(<br>)|(<br>)$/g, '');
				let content = '';
				_innerHTML.replace(/{card-list-item}([\s\S]*?){\/card-list-item}/g, function ($0, $1) {
					content += `<div class="blog_card__list-item">${$1.trim().replace(/^(<br>)|(<br>)$/g, '')}</div>`;
				});
				let htmlStr = `<div class="blog_card__list">${content}</div>`;
				if (getChildren(this, '_content')) {
					getChildren(this, '_content').innerHTML = htmlStr;
				} else {
					const span = document.createElement('span');
					span.className = '_content';
					span.style.display = 'block';
					span.innerHTML = htmlStr;
					this.appendChild(span);
				}
			}
		}
	);

	customElements.define(
		'blog-alert',
		class BlogAlert extends HTMLElement {
			constructor() {
				super();
				const _temp = getChildren(this, '_temp');
				this.options = {
					type: /^success$|^info$|^warning$|^error$/.test(this.getAttribute('type')) ? this.getAttribute('type') : 'info',
					content: _temp.innerHTML.trim().replace(/^(<br>)|(<br>)$/g, '') || '警告提示'
				};
				const htmlStr = `
					<div class="blog_alert ${this.options.type}">
						${this.options.content}
					</div>
				`;
				if (getChildren(this, '_content')) {
					getChildren(this, '_content').innerHTML = htmlStr;
				} else {
					const span = document.createElement('span');
					span.style.display = 'block';
					span.className = '_content';
					span.innerHTML = htmlStr;
					this.appendChild(span);
				}
			}
		}
	);

	customElements.define(
		'blog-timeline',
		class BlogTimeline extends HTMLElement {
			constructor() {
				super();
				const _temp = getChildren(this, '_temp');
				let _innerHTML = _temp.innerHTML.trim().replace(/^(<br>)|(<br>)$/g, '');
				let content = '';
				_innerHTML.replace(/{timeline-item([^}]*)}([\s\S]*?){\/timeline-item}/g, function ($0, $1, $2) {
					const attrs = parseAttrs($1, ['color']);
					content += `
					<div class="blog_timeline__item">
						<div class="blog_timeline__item-tail"></div>
						<div class="blog_timeline__item-circle" color="${escHtml(safeCss(attrs.color, '#19be6b'))}"></div>
						<div class="blog_timeline__item-content">${$2.trim().replace(/^(<br>)|(<br>)$/g, '')}</div>
					</div>
				`;
				});
				let htmlStr = `<div class="blog_timeline">${content}</div>`;
				if (getChildren(this, '_content')) {
					getChildren(this, '_content').innerHTML = htmlStr;
				} else {
					const span = document.createElement('span');
					span.className = '_content';
					span.style.display = 'block';
					span.innerHTML = htmlStr;
					this.appendChild(span);
				}
				this.querySelectorAll('.blog_timeline__item-circle').forEach((item, index) => {
					const color = item.getAttribute('color') || '#19be6b';
					item.style.borderColor = color;
				});
			}
		}
	);

	customElements.define(
		'blog-collapse',
		class BlogCollapse extends HTMLElement {
			constructor() {
				super();
				const _temp = getChildren(this, '_temp');
				let _innerHTML = _temp.innerHTML.trim().replace(/^(<br>)|(<br>)$/g, '');
				let content = '';
				_innerHTML.replace(/{collapse-item([^}]*)}([\s\S]*?){\/collapse-item}/g, function ($0, $1, $2) {
					const attrs = parseAttrs($1, ['label', 'open']);
					content += `
					<div class="blog_collapse__item" data-label="${escHtml(attrs.label || '折叠标题')}"${attrs.open ? ' data-open="1"' : ''}>
						<div class="blog_collapse__item-head">
							<div class="blog_collapse__item-head--label"></div>
							<svg class="blog_collapse__item-head--icon" xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24"><path d="M7.406 7.828L12 12.422l4.594-4.594L18 9.234l-6 6-6-6z"/></svg>
						</div>
						<div class="blog_collapse__item-wrapper">
							<div class="blog_collapse__item-wrapper--content">${$2.trim().replace(/^(<br>)|(<br>)$/g, '')}</div>
						</div>
					</div>
				`;
				});
				let htmlStr = `<div class="blog_collapse">${content}</div>`;
				if (getChildren(this, '_content')) {
					getChildren(this, '_content').innerHTML = htmlStr;
				} else {
					const span = document.createElement('span');
					span.className = '_content';
					span.style.display = 'block';
					span.innerHTML = htmlStr;
					this.appendChild(span);
				}
				this.querySelectorAll('.blog_collapse__item').forEach(item => {
					const label = item.getAttribute('data-label') || '折叠标题';
					const head = getChildren(item, 'blog_collapse__item-head');
					const headLabel = getChildren(head, 'blog_collapse__item-head--label');
					headLabel.textContent = label;
					const wrapper = getChildren(item, 'blog_collapse__item-wrapper');
					const content = getChildren(wrapper, 'blog_collapse__item-wrapper--content');
					const open = item.getAttribute('data-open');
					if (open !== null) {
						item.classList.add('active');
						wrapper.style.maxHeight = 'none';
					}
					head.addEventListener('click', () => {
						wrapper.style.maxHeight = content.offsetHeight + 'px';
						let timer = setTimeout(() => {
							if (item.classList.contains('active')) {
								item.classList.remove('active');
								wrapper.style.maxHeight = 0;
							} else {
								item.classList.add('active');
								wrapper.style.maxHeight = content.offsetHeight + 'px';
							}
							clearTimeout(timer);
						}, 30);
					});
				});
			}
		}
	);

	customElements.define(
		'blog-dplayer',
		class BlogDplayer extends HTMLElement {
			constructor() {
				super();
				this.options = {
					src: this.getAttribute('src'),
					player: this.getAttribute('player')
				};
				this.render();
			}
			render() {
				if (this.options.src) this.innerHTML = `<iframe allowfullscreen="true" class="blog_vplayer" src="${escHtml(safeUrl((this.options.player || '') + this.options.src))}"></iframe>`;
				else this.innerHTML = '播放地址未填写！';
			}
		}
	);

	customElements.define(
		'blog-bilibili',
		class BlogBilibili extends HTMLElement {
			constructor() {
				super();
				this.bvid = /^[A-Za-z0-9]+$/.test(this.getAttribute('bvid') || '') ? this.getAttribute('bvid') : '';
				this.page = /^\d{1,6}$/.test(this.getAttribute('page') || '') ? this.getAttribute('page') : '1';
				this.render();
			}
			render() {
				if (this.bvid) this.innerHTML = `<iframe allowfullscreen="true" class="blog_vplayer" src="//player.bilibili.com/player.html?bvid=${escHtml(this.bvid)}&page=${escHtml(this.page)}"></iframe>`;
				else this.innerHTML = 'Bvid未填写！';
			}
		}
	);

	customElements.define(
		'blog-tabs',
		class BlogTabs extends HTMLElement {
			constructor() {
				super();
				const _temp = getChildren(this, '_temp');
				let _innerHTML = _temp.innerHTML.trim().replace(/^(<br>)|(<br>)$/g, '');
				let navs = '';
				let contents = '';
				_innerHTML.replace(/{tabs-pane([^}]*)}([\s\S]*?){\/tabs-pane}/g, function ($0, $1, $2) {
					const attrs = parseAttrs($1, ['label']);
					const label = attrs.label || '';
					navs += `<div class="blog_tabs__head-item" data-label="${escHtml(label)}"></div>`;
					contents += `<div style="display: none" class="blog_tabs__body-item" data-label="${escHtml(label)}">${$2.trim().replace(/^(<br>)|(<br>)$/g, '')}</div>`;
				});
				let htmlStr = `
                <div class="blog_tabs">
                    <div class="blog_tabs__head">${navs}</div>
                    <div class="blog_tabs__body">${contents}</div>
                </div>
            `;
				if (getChildren(this, '_content')) {
					getChildren(this, '_content').innerHTML = htmlStr;
				} else {
					const span = document.createElement('span');
					span.className = '_content';
					span.style.display = 'block';
					span.innerHTML = htmlStr;
					this.appendChild(span);
				}
				const heads = this.querySelectorAll('.blog_tabs__head-item');
				const bodies = this.querySelectorAll('.blog_tabs__body-item');
				heads.forEach((item, index) => {
					const label = item.getAttribute('data-label') || '';
					item.textContent = label;
					item.addEventListener('click', () => {
						heads.forEach(_item => _item.classList.remove('active'));
						bodies.forEach(_item => (_item.style.display = 'none'));
						const body = bodies[index];
						if (body) body.style.display = 'block';
						item.classList.add('active');
					});
					if (index === 0) item.click();
				});
			}
		}
	);

	customElements.define(
		'blog-gird',
		class BlogGird extends HTMLElement {
			constructor() {
				super();
				this.options = {
					column: Math.min(12, Math.max(1, parseInt(this.getAttribute('column'), 10) || 3)),
					gap: Math.min(60, Math.max(0, parseInt(this.getAttribute('gap'), 10) || 15))
				};
				const _temp = getChildren(this, '_temp');
				let _innerHTML = _temp.innerHTML.trim().replace(/^(<br>)|(<br>)$/g, '');
				let contents = '';
				_innerHTML.replace(/{gird-item}([\s\S]*?){\/gird-item}/g, function ($0, $1) {
					contents += `<div class="blog_gird__item">${$1.trim().replace(/^(<br>)|(<br>)$/g, '')}</div>`;
				});
				let htmlStr = `<div class="blog_gird" style="gap: ${this.options.gap}px; grid-template-columns: repeat(${this.options.column}, 1fr);">${contents}</div>`;
				if (getChildren(this, '_content')) {
					getChildren(this, '_content').innerHTML = htmlStr;
				} else {
					const span = document.createElement('span');
					span.className = '_content';
					span.style.display = 'block';
					span.innerHTML = htmlStr;
					this.appendChild(span);
				}
			}
		}
	);

	customElements.define(
		'blog-copy',
		class BlogCopy extends HTMLElement {
			constructor() {
				super();
				this.options = {
					showText: this.getAttribute('showText') || '点击复制',
					copyText: this.getAttribute('copyText') || '默认文本'
				};
				this.innerHTML = `<span class="blog_copy" style="cursor: pointer; user-select: none;">${escHtml(this.options.showText)}</span>`;
				const button = getChildren(this, 'blog_copy');
				if (typeof ClipboardJS !== 'undefined' && typeof Qmsg !== 'undefined') {
					new ClipboardJS(button, { text: () => this.options.copyText }).on('success', () => Qmsg.success('复制成功！'));
				} else {
					button.addEventListener('click', () => alert('该功能请前往前台查看！'));
				}
			}
		}
	);

	// 旧文章仍可能写 <joe-*> 短代码标签，注册为同一构造器的别名
	[
		'mtitle', 'mp3', 'music', 'mlist', 'abtn', 'anote', 'dotted', 'cloud',
		'hide', 'card-default', 'message', 'progress', 'callout', 'card-describe',
		'card-list', 'alert', 'timeline', 'collapse', 'dplayer', 'bilibili',
		'tabs', 'gird', 'copy',
	].forEach((name) => {
		const ctor = customElements.get('blog-' + name);
		if (ctor && !customElements.get('joe-' + name)) customElements.define('joe-' + name, class extends ctor {});
	});

	$('.blog_detail__article p:empty').remove();
});
