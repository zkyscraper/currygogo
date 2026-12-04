<template>
	<view class="shell">
		<web-view v-if="url" :src="url" @message="onMessage" @error="onError"></web-view>
	</view>
</template>

<script>
	// ====== 只改这两行 ======
	const SITE = 'https://pm.currygogo.top/' // 平台首页（带菜单 / 项目 / 工作站）
	const TOKEN = '' // 平台走账号登录，一般留空；只有 /channel/ 页面才需要渠道令牌
	// ========================

	export default {
		data() {
			return {
				url: '',
				recorder: null,
				discard: false,
				pendingTicket: '',
				audioBase64: ''
			}
		},
		onLoad() {
			const q = TOKEN ? '?token=' + encodeURIComponent(TOKEN) : ''
			this.url = SITE + q
		},
		onReady() {
			// #ifdef APP-PLUS
			let tries = 0
			const mark = () => {
				const child = this.childWebview()
				if (child) {
					try {
						child.evalJS('window.__nativeVoiceReady && window.__nativeVoiceReady();')
					} catch (e) {}
				}
				tries += 1
				if (tries < 20) setTimeout(mark, 2000)
			}
			setTimeout(mark, 800)
			// #endif
		},
		onBackPress() {
			return false
		},
		methods: {
			childWebview() {
				// #ifdef APP-PLUS
				try {
					const kids = plus.webview.currentWebview().children()
					if (kids && kids.length) return kids[kids.length - 1]
				} catch (e) {}
				// #endif
				return null
			},
			pushToPage(kind, payload) {
				const child = this.childWebview()
				if (!child) return
				const text = JSON.stringify(String(payload || ''))
				const code = kind === 'audio'
					? 'window.__nativeVoice && window.__nativeVoice(' + text + ');'
					: 'window.__nativeVoiceError && window.__nativeVoiceError(' + text + ');'
				try {
					child.evalJS(code)
				} catch (e) {}
			},
			ensureRecorder() {
				if (this.recorder) return this.recorder
				const manager = uni.getRecorderManager()
				manager.onStop((res) => this.handleRecorderStop(res))
				manager.onError((err) => {
					this.pushToPage('error', (err && err.errMsg) || '录音失败')
				})
				this.recorder = manager
				return manager
			},
			startNativeRecord() {
				try {
					this.discard = false
					this.ensureRecorder().start({
						format: 'mp3',
						sampleRate: 16000,
						duration: 60000,
						hideTips: true
					})
				} catch (e) {
					this.pushToPage('error', '无法开始录音')
				}
			},
			stopNativeRecord(ticket) {
				this.pendingTicket = String(ticket || '')
				try {
					this.ensureRecorder().stop()
				} catch (e) {
					this.pushToPage('error', '无法结束录音')
				}
			},
			uploadAudio(path, ticket) {
				const base64 = this.audioBase64
				const url = SITE + 'api/asr?ticket=' + encodeURIComponent(ticket)
				uni.request({
					url,
					method: 'POST',
					header: { 'Content-Type': 'application/json' },
					data: { audio: base64, format: 'mp3' },
					success: () => {},
					fail: () => {
						this.pushToPage('error', '录音上传失败')
					}
				})
			},
			cancelNativeRecord() {
				this.discard = true
				try {
					this.ensureRecorder().stop()
				} catch (e) {}
			},
			handleRecorderStop(res) {
				if (this.discard) {
					this.discard = false
					return
				}
				const path = res && res.tempFilePath
				if (!path) {
					this.pushToPage('error', '没有拿到录音文件')
					return
				}
				// #ifdef APP-PLUS
				plus.io.resolveLocalFileSystemURL(
					path,
					(entry) => {
						entry.file(
							(file) => {
								const reader = new plus.io.FileReader()
								reader.onloadend = (event) => {
									const dataUrl = (event && event.target && event.target.result) || ''
									const base64 = String(dataUrl).replace(/^data:[^,]*,/, '')
									this.audioBase64 = base64
									if (this.pendingTicket) {
										const ticket = this.pendingTicket
										this.pendingTicket = ''
										this.uploadAudio(path, ticket)
									} else {
										this.pushToPage('audio', base64)
									}
								}
								reader.onerror = () => this.pushToPage('error', '读取录音失败')
								reader.readAsDataURL(file)
							},
							() => this.pushToPage('error', '读取录音文件失败')
						)
					},
					() => this.pushToPage('error', '打不开录音文件')
				)
				// #endif
			},
			onMessage(e) {
				const list = (e && e.detail && e.detail.data) || []
				const msg = Array.isArray(list) ? list[list.length - 1] : list
				if (!msg) return
				if (msg.action === 'request-exit') {
					uni.showModal({
						title: '苦力狗工厂',
						content: '要退出应用吗？',
						confirmText: '退出',
						cancelText: '取消',
						success: (res) => {
							if (res.confirm) {
								// #ifdef APP-PLUS
								plus.runtime.quit()
								// #endif
							}
						}
					})
					return
				}
				if (msg.action === 'record-start') this.startNativeRecord()
				else if (msg.action === 'record-stop') this.stopNativeRecord(msg.ticket)
				else if (msg.action === 'record-cancel') this.cancelNativeRecord()
			},
			onError() {
				uni.showToast({
					title: '页面加载失败，请检查网络',
					icon: 'none',
					duration: 2500
				})
			}
		}
	}
</script>

<style>
	.shell {
		width: 100%;
		height: 100%;
	}
</style>
