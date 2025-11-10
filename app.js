// ===== EPUB Parser =====
class EPUBParser {
    constructor(file) {
        this.file = file;
        this.chapters = [];
    }

    async parse() {
        const JSZip = await this.loadJSZip();
        const zip = await JSZip.loadAsync(this.file);
        
        // Find content files (HTML files in OPS or OEBPS directory)
        const contentFiles = Object.keys(zip.files)
            .filter(name => name.match(/\.(x?html?)$/i) && !name.includes('nav.'))
            .sort();

        for (const filename of contentFiles) {
            const content = await zip.files[filename].async('text');
            const chapter = this.parseChapter(content, filename);
            if (chapter && chapter.text.trim().length > 0) {
                this.chapters.push(chapter);
            }
        }

        return this.chapters;
    }

    parseChapter(htmlContent, filename) {
        const parser = new DOMParser();
        const doc = parser.parseFromString(htmlContent, 'text/html');
        
        // Extract title from h1, h2, or title tag
        let title = '';
        const heading = doc.querySelector('h1, h2, h3');
        if (heading) {
            title = heading.textContent.trim();
        } else {
            const titleTag = doc.querySelector('title');
            if (titleTag) {
                title = titleTag.textContent.trim();
            }
        }
        
        // Fallback to filename
        if (!title) {
            title = filename.split('/').pop().replace(/\.[^.]+$/, '');
        }

        // Extract all paragraph content
        const paragraphs = Array.from(doc.querySelectorAll('p'))
            .map(p => p.textContent.trim())
            .filter(text => text.length > 0);

        const allText = paragraphs.join('\n\n');

        return {
            title,
            filename,
            text: allText,
            paragraphs: paragraphs
        };
    }

    async loadJSZip() {
        // Load JSZip from CDN
        if (window.JSZip) return window.JSZip;
        
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
            script.onload = () => resolve(window.JSZip);
            script.onerror = reject;
            document.head.appendChild(script);
        });
    }
}

// ===== Text Chunker =====
class TextChunker {
    constructor(text, targetDuration = 30, minDuration = 10) {
        this.text = text;
        this.targetDuration = targetDuration;
        this.minDuration = minDuration;
        // Average speaking rate: ~150 words per minute = 2.5 words per second
        this.wordsPerSecond = 2.5;
    }

    createChunks() {
        const targetWords = this.targetDuration * this.wordsPerSecond;
        const minWords = this.minDuration * this.wordsPerSecond;
        const paragraphs = this.text.split(/\n\n+/);
        const chunks = [];
        let currentChunk = [];
        let currentWordCount = 0;

        for (const para of paragraphs) {
            const words = para.split(/\s+/).length;
            
            if (currentWordCount + words > targetWords && currentChunk.length > 0) {
                // Start new chunk
                chunks.push({
                    text: currentChunk.join('\n\n'),
                    wordCount: currentWordCount,
                    estimatedDuration: currentWordCount / this.wordsPerSecond
                });
                currentChunk = [para];
                currentWordCount = words;
            } else {
                currentChunk.push(para);
                currentWordCount += words;
            }
        }

        // Add remaining chunk
        if (currentChunk.length > 0) {
            chunks.push({
                text: currentChunk.join('\n\n'),
                wordCount: currentWordCount,
                estimatedDuration: currentWordCount / this.wordsPerSecond
            });
        }

        // Merge chunks that are too short
        const mergedChunks = [];
        for (let i = 0; i < chunks.length; i++) {
            const chunk = chunks[i];
            
            // If this chunk is too short and not the last one, merge with next
            if (chunk.wordCount < minWords && i < chunks.length - 1) {
                const nextChunk = chunks[i + 1];
                const merged = {
                    text: chunk.text + '\n\n' + nextChunk.text,
                    wordCount: chunk.wordCount + nextChunk.wordCount,
                    estimatedDuration: (chunk.wordCount + nextChunk.wordCount) / this.wordsPerSecond
                };
                mergedChunks.push(merged);
                i++; // Skip the next chunk since we merged it
            } else {
                mergedChunks.push(chunk);
            }
        }

        return mergedChunks;
    }
}

// ===== Storage Manager for IndexedDB =====
class StorageManager {
    constructor() {
        this.dbName = 'AudioBookDB';
        this.dbVersion = 1;
        this.db = null;
    }

    async init() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.dbName, this.dbVersion);
            
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                this.db = request.result;
                resolve();
            };
            
            request.onupgradeneeded = (event) => {
                const db = event.target.result;
                
                // Store for audio blobs
                if (!db.objectStoreNames.contains('audioChunks')) {
                    db.createObjectStore('audioChunks', { keyPath: 'id' });
                }
                
                // Store for book metadata
                if (!db.objectStoreNames.contains('books')) {
                    db.createObjectStore('books', { keyPath: 'id' });
                }
            };
        });
    }

    async saveAudioChunk(chunkId, audioBlob) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['audioChunks'], 'readwrite');
            const store = transaction.objectStore('audioChunks');
            const request = store.put({ id: chunkId, blob: audioBlob, timestamp: Date.now() });
            
            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
        });
    }

    async getAudioChunk(chunkId) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['audioChunks'], 'readonly');
            const store = transaction.objectStore('audioChunks');
            const request = store.get(chunkId);
            
            request.onsuccess = () => {
                if (request.result) {
                    resolve(request.result.blob);
                } else {
                    resolve(null);
                }
            };
            request.onerror = () => reject(request.error);
        });
    }

    async saveBook(bookId, bookData) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['books'], 'readwrite');
            const store = transaction.objectStore('books');
            const request = store.put({ id: bookId, ...bookData, lastAccessed: Date.now() });
            
            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
        });
    }

    async getBook(bookId) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['books'], 'readonly');
            const store = transaction.objectStore('books');
            const request = store.get(bookId);
            
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    async getAllBooks() {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['books'], 'readonly');
            const store = transaction.objectStore('books');
            const request = store.getAll();
            
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    async deleteBook(bookId) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['books', 'audioChunks'], 'readwrite');
            
            // Delete book metadata
            transaction.objectStore('books').delete(bookId);
            
            // Delete all audio chunks for this book
            const audioStore = transaction.objectStore('audioChunks');
            const cursorRequest = audioStore.openCursor();
            
            cursorRequest.onsuccess = (event) => {
                const cursor = event.target.result;
                if (cursor) {
                    if (cursor.value.id.startsWith(`${bookId}-chunk-`)) {
                        cursor.delete();
                    }
                    cursor.continue();
                } else {
                    resolve();
                }
            };
            
            cursorRequest.onerror = () => reject(cursorRequest.error);
        });
    }
}

// ===== Google TTS Client =====
class GoogleTTSClient {
    constructor(apiKey, storageManager, bookId) {
        this.apiKey = apiKey;
        this.cache = new Map();
        this.storageManager = storageManager;
        this.bookId = bookId;
        this.voice = 'en-US-Chirp3-HD-Enceladus'; // Default voice
        this.speakingRate = 1.0;
        this.pitch = 0;
    }

    async fetchVoices() {
        const response = await fetch(`https://texttospeech.googleapis.com/v1beta1/voices?key=${this.apiKey}`);
        if (!response.ok) {
            throw new Error(`Failed to fetch voices: ${response.statusText}`);
        }
        const data = await response.json();
        return data.voices || [];
    }

    async generateSpeech(text, chunkId) {
        const fullChunkId = `${this.bookId}-${chunkId}`;
        
        // Check memory cache first
        if (this.cache.has(fullChunkId)) {
            return this.cache.get(fullChunkId);
        }

        // Check IndexedDB
        const cachedBlob = await this.storageManager.getAudioChunk(fullChunkId);
        if (cachedBlob) {
            const audioUrl = URL.createObjectURL(cachedBlob);
            this.cache.set(fullChunkId, audioUrl);
            return audioUrl;
        }

        // Generate new audio
        const API_URL = `https://texttospeech.googleapis.com/v1beta1/text:synthesize?key=${this.apiKey}`;
        
        // Extract language code from voice name (e.g., "en-US-Chirp3-HD-Enceladus" -> "en-US")
        const languageCode = this.voice.split('-').slice(0, 2).join('-');
        
        const requestBody = {
            input: { text },
            voice: {
                languageCode: languageCode,
                name: this.voice
            },
            audioConfig: {
                audioEncoding: 'MP3',
                speakingRate: this.speakingRate,
                pitch: this.pitch
            }
        };

        const response = await fetch(API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestBody)
        });

        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(`Google TTS API error: ${errorData.error?.message || response.statusText}`);
        }

        const data = await response.json();
        
        if (!data.audioContent) {
            throw new Error('No audio content received from Google TTS');
        }

        // Convert base64 to blob
        const base64Data = data.audioContent;
        const binaryData = atob(base64Data);
        const bytes = new Uint8Array(binaryData.length);
        for (let i = 0; i < binaryData.length; i++) {
            bytes[i] = binaryData.charCodeAt(i);
        }
        const audioBlob = new Blob([bytes], { type: 'audio/mp3' });
        const audioUrl = URL.createObjectURL(audioBlob);
        
        // Cache in memory
        this.cache.set(fullChunkId, audioUrl);
        
        // Save to IndexedDB
        await this.storageManager.saveAudioChunk(fullChunkId, audioBlob);
        
        return audioUrl;
    }

    clearCache() {
        for (const url of this.cache.values()) {
            URL.revokeObjectURL(url);
        }
        this.cache.clear();
    }
}

// ===== Gemini TTS Client =====
class GeminiTTSClient {
    constructor(apiKey, storageManager, bookId, model = 'gemini-2.5-flash-preview-tts') {
        this.apiKey = apiKey;
        this.cache = new Map();
        this.storageManager = storageManager;
        this.bookId = bookId;
        this.model = model; // 'gemini-2.5-flash-preview-tts' or 'gemini-2.5-pro-preview-tts'
        this.voice = 'Enceladus'; // Gemini uses simple voice names
        this.systemPrompt = 'You are narrating a story. Speak naturally and smoothly, to immerse the listener, and match the energy of the writing to your speech:';
    }

    async generateSpeech(text, chunkId) {
        const fullChunkId = `${this.bookId}-${chunkId}`;
        
        // Check memory cache first
        if (this.cache.has(fullChunkId)) {
            return this.cache.get(fullChunkId);
        }

        // Check IndexedDB
        const cachedBlob = await this.storageManager.getAudioChunk(fullChunkId);
        if (cachedBlob) {
            const audioUrl = URL.createObjectURL(cachedBlob);
            this.cache.set(fullChunkId, audioUrl);
            return audioUrl;
        }

        // Generate new audio
        const API_URL = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`;
        
        const requestBody = {
            contents: [{
                parts: [{
                    text: `${this.systemPrompt} ${text}`
                }]
            }],
            generationConfig: {
                responseModalities: ["AUDIO"],
                speechConfig: {
                    voiceConfig: {
                        prebuiltVoiceConfig: {
                            voiceName: this.voice
                        }
                    }
                }
            },
            model: this.model
        };

        const response = await fetch(API_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': this.apiKey
            },
            body: JSON.stringify(requestBody)
        });

        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(`Gemini TTS API error: ${errorData.error?.message || response.statusText}`);
        }

        const data = await response.json();
        const audioData = data.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        
        if (!audioData) {
            throw new Error('No audio content received from Gemini TTS');
        }

        // Convert PCM to WAV
        const wavDataUrl = this.pcmToWav(audioData, 24000, 1, 16);
        
        // Convert data URL to blob
        const response2 = await fetch(wavDataUrl);
        const audioBlob = await response2.blob();
        const audioUrl = URL.createObjectURL(audioBlob);
        
        // Cache in memory
        this.cache.set(fullChunkId, audioUrl);
        
        // Save to IndexedDB
        await this.storageManager.saveAudioChunk(fullChunkId, audioBlob);
        
        return audioUrl;
    }

    pcmToWav(base64pcm, sampleRate, numChannels, bitsPerSample) {
        // Decode Base64 string to binary
        const pcmData = atob(base64pcm);
        const pcmDataLength = pcmData.length;
        
        // Create a 44-byte WAV header
        const header = new ArrayBuffer(44);
        const view = new DataView(header);
        const bytesPerSample = bitsPerSample / 8;

        // RIFF chunk descriptor
        this.writeString(view, 0, 'RIFF');
        view.setUint32(4, 36 + pcmDataLength, true);
        this.writeString(view, 8, 'WAVE');
        
        // "fmt " sub-chunk
        this.writeString(view, 12, 'fmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, numChannels, true);
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
        view.setUint16(32, numChannels * bytesPerSample, true);
        view.setUint16(34, bitsPerSample, true);
        
        // "data" sub-chunk
        this.writeString(view, 36, 'data');
        view.setUint32(40, pcmDataLength, true);

        // Combine header and PCM data
        const headerBytes = new Uint8Array(header);
        const pcmBytes = new Uint8Array(pcmDataLength);
        for (let i = 0; i < pcmDataLength; i++) {
            pcmBytes[i] = pcmData.charCodeAt(i);
        }
        
        const wavBytes = new Uint8Array(44 + pcmDataLength);
        wavBytes.set(headerBytes, 0);
        wavBytes.set(pcmBytes, 44);

        // Convert to Base64
        let wavBase64 = '';
        for (let i = 0; i < wavBytes.length; i++) {
            wavBase64 += String.fromCharCode(wavBytes[i]);
        }
        
        return 'data:audio/wav;base64,' + btoa(wavBase64);
    }
    
    writeString(view, offset, string) {
        for (let i = 0; i < string.length; i++) {
            view.setUint8(offset + i, string.charCodeAt(i));
        }
    }

    clearCache() {
        for (const url of this.cache.values()) {
            URL.revokeObjectURL(url);
        }
        this.cache.clear();
    }
}

// ===== OpenAI TTS Client =====
class TTSClient {
    constructor(apiKey, storageManager, bookId) {
        this.apiKey = apiKey;
        this.cache = new Map();
        this.storageManager = storageManager;
        this.bookId = bookId;
    }

    async generateSpeech(text, chunkId) {
        const fullChunkId = `${this.bookId}-${chunkId}`;
        
        // Check memory cache first
        if (this.cache.has(fullChunkId)) {
            return this.cache.get(fullChunkId);
        }

        // Check IndexedDB
        const cachedBlob = await this.storageManager.getAudioChunk(fullChunkId);
        if (cachedBlob) {
            const audioUrl = URL.createObjectURL(cachedBlob);
            this.cache.set(fullChunkId, audioUrl);
            return audioUrl;
        }

        // Generate new audio
        const response = await fetch('https://api.openai.com/v1/audio/speech', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${this.apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model: 'tts-1',
                voice: 'onyx', // Can make this configurable
                input: text,
                speed: 1.0
            })
        });

        if (!response.ok) {
            throw new Error(`TTS API error: ${response.statusText}`);
        }

        const audioBlob = await response.blob();
        const audioUrl = URL.createObjectURL(audioBlob);
        
        // Cache in memory
        this.cache.set(fullChunkId, audioUrl);
        
        // Save to IndexedDB
        await this.storageManager.saveAudioChunk(fullChunkId, audioBlob);
        
        return audioUrl;
    }

    clearCache() {
        // Revoke all object URLs to free memory
        for (const url of this.cache.values()) {
            URL.revokeObjectURL(url);
        }
        this.cache.clear();
    }
}

// ===== Playback Manager =====
class PlaybackManager {
    constructor(chunks, ttsClient, bookId = null) {
        this.chunks = chunks;
        this.ttsClient = ttsClient;
        this.currentIndex = 0;
        this.audio = new Audio();
        this.isPlaying = false;
        this.isPaused = false;
        this.generatingIndex = null;
        this.generationPromises = new Map();
        this.generatedChunks = new Map(); // Map of chunkIndex -> {model, voice, timestamp}
        this.bookId = bookId;
        this.storageManager = window.app?.storageManager;

        // Set up audio event listeners
        this.audio.addEventListener('ended', () => this.onAudioEnded());
        this.audio.addEventListener('timeupdate', () => this.onTimeUpdate());
        this.audio.addEventListener('loadedmetadata', () => this.onLoadedMetadata());
    }

    async checkChunkExists(chunkIndex) {
        if (!this.storageManager || !this.bookId) return null;
        
        const chunkId = `${this.bookId}-chunk-${chunkIndex}`;
        const blob = await this.storageManager.getAudioChunk(chunkId);
        return blob ? true : false;
    }

    async getChunkInfo(chunkIndex) {
        // Returns actual info about chunk or null if doesn't exist
        const exists = await this.checkChunkExists(chunkIndex);
        if (!exists) return null;
        
        return this.generatedChunks.get(chunkIndex) || { model: 'unknown', voice: 'unknown' };
    }

    async play() {
        if (this.currentIndex >= this.chunks.length) {
            return;
        }

        this.isPlaying = true;
        this.isPaused = false;

        // Generate current chunk if needed
        const currentChunkId = `chunk-${this.currentIndex}`;
        if (!this.generationPromises.has(currentChunkId)) {
            // Determine model name
            let model;
            if (this.ttsClient.constructor.name === 'GoogleTTSClient') {
                model = this.ttsClient.voice || 'google-chirp3-hd';
            } else if (this.ttsClient.constructor.name === 'GeminiTTSClient') {
                model = this.ttsClient.model;
            } else {
                model = 'openai-tts-1';
            }
            
            const promise = this.ttsClient.generateSpeech(this.chunks[this.currentIndex].text, currentChunkId)
                .then(audioUrl => {
                    this.generatedChunks.set(this.currentIndex, {
                        model: model,
                        voice: this.ttsClient.voice,
                        timestamp: Date.now()
                    });
                    this.updateUI();
                    this.saveState();
                    return audioUrl;
                });
            this.generationPromises.set(currentChunkId, promise);
        }

        // Wait for current chunk and play
        const audioUrl = await this.generationPromises.get(currentChunkId);
        this.audio.src = audioUrl;
        await this.audio.play();

        // Start generating next chunks only when playing
        this.startGeneratingNext();

        // Update UI
        this.updateUI();
        this.saveState();
    }

    pause() {
        this.audio.pause();
        this.isPlaying = false;
        this.isPaused = true;
        this.updateUI();
    }

    async next() {
        if (this.currentIndex < this.chunks.length - 1) {
            this.currentIndex++;
            if (this.isPlaying) {
                await this.play();
            } else {
                // Just update UI, don't start generating
                this.updateUI();
            }
        }
    }

    async previous() {
        if (this.currentIndex > 0) {
            this.currentIndex--;
            if (this.isPlaying) {
                await this.play();
            } else {
                // Just update UI, don't start generating
                this.updateUI();
            }
        }
    }

    stop() {
        this.audio.pause();
        this.audio.currentTime = 0;
        this.isPlaying = false;
        this.isPaused = false;
        this.updateUI();
    }

    async startGeneratingNext() {
        const nextIndex = this.currentIndex + 1;
        if (nextIndex < this.chunks.length) {
            const nextChunkId = `chunk-${nextIndex}`;
            if (!this.generationPromises.has(nextChunkId)) {
                this.generatingIndex = nextIndex;
                this.updateUI();
                
                // Determine model name
                let model;
                if (this.ttsClient.constructor.name === 'GoogleTTSClient') {
                    model = this.ttsClient.voice || 'google-chirp3-hd';
                } else if (this.ttsClient.constructor.name === 'GeminiTTSClient') {
                    model = this.ttsClient.model; // 'gemini-2.5-flash-preview-tts' or 'gemini-2.5-pro-preview-tts'
                } else {
                    model = 'openai-tts-1';
                }
                
                const promise = this.ttsClient.generateSpeech(this.chunks[nextIndex].text, nextChunkId)
                    .then(audioUrl => {
                        this.generatedChunks.set(nextIndex, {
                            model: model,
                            voice: this.ttsClient.voice,
                            timestamp: Date.now()
                        });
                        this.updateUI();
                        this.saveState();
                        return audioUrl;
                    });
                
                this.generationPromises.set(nextChunkId, promise);
            }
        }
    }

    async onAudioEnded() {
        // Automatically play next chunk
        if (this.currentIndex < this.chunks.length - 1) {
            this.currentIndex++;
            await this.play();
        } else {
            this.isPlaying = false;
            this.updateUI();
        }
    }

    onTimeUpdate() {
        const current = this.audio.currentTime;
        const duration = this.audio.duration;
        
        if (duration > 0) {
            const progress = (current / duration) * 100;
            document.getElementById('progress-bar').style.width = `${progress}%`;
            document.getElementById('time-display').textContent = 
                `${this.formatTime(current)} / ${this.formatTime(duration)}`;
        }
    }

    onLoadedMetadata() {
        this.updateUI();
    }

    formatTime(seconds) {
        const mins = Math.floor(seconds / 60);
        const secs = Math.floor(seconds % 60);
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    }

    updateUI() {
        // Update play/pause button
        const playBtn = document.getElementById('play-pause-btn');
        playBtn.textContent = this.isPlaying ? '⏸️ Pause' : '▶️ Play';

        // Update current chunk display
        this.updateChunkDisplay('current-chunk', this.currentIndex);
        
        // Update generating chunk display
        const nextIndex = this.currentIndex + 1;
        if (nextIndex < this.chunks.length) {
            this.updateChunkDisplay('generating-chunk', nextIndex);
        } else {
            document.querySelector('#generating-chunk .chunk-text').textContent = 'No more chunks';
        }

        // Update waiting chunk display
        const nextNextIndex = this.currentIndex + 2;
        if (nextNextIndex < this.chunks.length) {
            this.updateChunkDisplay('waiting-chunk', nextNextIndex);
        } else {
            document.querySelector('#waiting-chunk .chunk-text').textContent = 'No more chunks';
        }

        // Highlight in full text
        this.highlightCurrentChunkInFullText();
    }

    updateChunkDisplay(elementId, chunkIndex) {
        const element = document.querySelector(`#${elementId} .chunk-text`);
        const labelElement = document.querySelector(`#${elementId} .chunk-label`);
        
        if (chunkIndex < this.chunks.length) {
            const chunk = this.chunks[chunkIndex];
            const preview = chunk.text.substring(0, 200) + (chunk.text.length > 200 ? '...' : '');
            
            // Show chapter title if this is first chunk in chapter
            let displayText = preview;
            if (chunk.isFirstInChapter) {
                displayText = `📖 ${chunk.chapterTitle}\n\n${preview}`;
            }
            element.textContent = displayText;
            
            // Get actual chunk state
            const metadata = this.generatedChunks.get(chunkIndex);
            const isGenerating = this.generationPromises.has(`chunk-${chunkIndex}`) && !metadata;
            
            // Update label based on actual state
            if (elementId === 'current-chunk') {
                if (metadata) {
                    labelElement.innerHTML = `🔊 Currently Playing <span class="chunk-badge generated">${metadata.model}</span>`;
                } else if (isGenerating) {
                    labelElement.innerHTML = '🔊 Currently Playing <span class="chunk-badge generating">Generating...</span>';
                } else {
                    labelElement.innerHTML = '🔊 Currently Playing <span class="chunk-badge ungenerated">No Audio</span>';
                }
            } else if (elementId === 'generating-chunk') {
                if (metadata) {
                    labelElement.innerHTML = `Next Chunk <span class="chunk-badge generated">${metadata.model}</span>`;
                } else if (isGenerating) {
                    labelElement.innerHTML = 'Next Chunk <span class="chunk-badge generating">Generating...</span>';
                } else {
                    labelElement.innerHTML = 'Next Chunk <span class="chunk-badge ungenerated">No Audio</span>';
                }
            } else if (elementId === 'waiting-chunk') {
                if (metadata) {
                    labelElement.innerHTML = `Queued <span class="chunk-badge generated">${metadata.model}</span>`;
                } else if (isGenerating) {
                    labelElement.innerHTML = 'Queued <span class="chunk-badge generating">Generating...</span>';
                } else {
                    labelElement.innerHTML = 'Queued <span class="chunk-badge ungenerated">No Audio</span>';
                }
            }
        }
    }

    highlightCurrentChunkInFullText() {
        const fullText = document.getElementById('full-text');
        if (!fullText.dataset.chunksRendered) return;

        // Remove all highlights
        fullText.querySelectorAll('.chunk-segment').forEach((el, idx) => {
            el.classList.remove('active', 'next', 'upcoming');
            
            // Add state badges based on actual data
            const metadata = this.generatedChunks.get(idx);
            const isGenerating = this.generationPromises.has(`chunk-${idx}`) && !metadata;
            
            // Remove existing badge
            const existingBadge = el.querySelector('.chunk-state-badge');
            if (existingBadge) {
                existingBadge.remove();
            }
            
            // Add new badge
            const badge = document.createElement('span');
            badge.className = 'chunk-state-badge';
            
            if (metadata) {
                badge.textContent = metadata.model;
                badge.classList.add('generated');
            } else if (isGenerating) {
                badge.textContent = 'Generating...';
                badge.classList.add('generating');
            } else {
                badge.textContent = 'No Audio';
                badge.classList.add('ungenerated');
            }
            
            el.insertBefore(badge, el.firstChild);
            
            if (idx === this.currentIndex) {
                el.classList.add('active');
            } else if (idx === this.currentIndex + 1) {
                el.classList.add('next');
            } else if (idx === this.currentIndex + 2) {
                el.classList.add('upcoming');
            }
        });
    }

    saveState() {
        if (!this.bookId) return;
        
        const state = {
            currentIndex: this.currentIndex,
            generatedChunks: Array.from(this.generatedChunks.entries()),
            timestamp: Date.now()
        };
        
        localStorage.setItem(`book-state-${this.bookId}`, JSON.stringify(state));
        
        // Also update book in IndexedDB
        if (window.app && window.app.storageManager) {
            window.app.storageManager.getBook(this.bookId).then(book => {
                if (book) {
                    window.app.storageManager.saveBook(this.bookId, {
                        ...book,
                        currentChunk: this.currentIndex,
                        generatedChunks: Array.from(this.generatedChunks.entries())
                    });
                }
            });
        }
    }

    loadState() {
        if (!this.bookId) return;
        
        const stateJson = localStorage.getItem(`book-state-${this.bookId}`);
        if (stateJson) {
            const state = JSON.parse(stateJson);
            this.currentIndex = state.currentIndex || 0;
            this.generatedChunks = new Map(state.generatedChunks || []);
        }
    }
}

// ===== App Controller =====
class AudioBookApp {
    constructor() {
        this.chapters = [];
        this.selectedChapter = 0;
        this.chunks = [];
        this.ttsClient = null;
        this.playbackManager = null;
        this.storageManager = new StorageManager();
        this.currentBookId = null;
        this.currentBookTitle = '';
        this.ttsProvider = 'openai'; // 'openai' or 'google'
        this.googleVoices = [];

        this.init();
    }

    async init() {
        await this.storageManager.init();
        this.initEventListeners();
        await this.showLibrary();
    }

    initEventListeners() {
        // File upload
        document.getElementById('epub-input').addEventListener('change', (e) => this.handleFileUpload(e));

        // Chapter selection
        document.getElementById('start-narration-btn').addEventListener('click', () => this.startNarration());

        // Playback controls
        document.getElementById('play-pause-btn').addEventListener('click', () => this.togglePlayPause());
        document.getElementById('prev-btn').addEventListener('click', () => this.playbackManager?.previous());
        document.getElementById('next-btn').addEventListener('click', () => this.playbackManager?.next());
        document.getElementById('stop-btn').addEventListener('click', () => this.playbackManager?.stop());

        // Library buttons
        document.getElementById('library-btn')?.addEventListener('click', () => {
            this.showLibrary();
            document.getElementById('library-section').classList.remove('hidden');
            document.getElementById('upload-section').classList.remove('active');
            document.getElementById('selection-section').classList.add('hidden');
            document.getElementById('playback-section').classList.add('hidden');
        });
        
        document.getElementById('add-new-book-btn')?.addEventListener('click', () => {
            document.getElementById('library-section').classList.add('hidden');
            document.getElementById('upload-section').classList.add('active');
            document.getElementById('epub-input').click();
        });

        // TTS Provider selection
        document.getElementById('tts-provider')?.addEventListener('change', (e) => {
            this.ttsProvider = e.target.value;
            this.toggleTTSProviderUI();
            if (this.ttsProvider === 'google') {
                this.loadGoogleVoices();
            }
        });

        // Playback TTS Provider selection
        document.getElementById('playback-tts-provider')?.addEventListener('change', (e) => {
            const googleVoiceSection = document.getElementById('playback-google-voice-section');
            
            if (e.target.value === 'openai') {
                googleVoiceSection?.classList.add('hidden');
            } else {
                // Google, Gemini Flash, and Gemini Pro all use same voice selector
                googleVoiceSection?.classList.remove('hidden');
                if (e.target.value === 'google') {
                    this.syncGoogleVoicesToPlayback();
                }
            }
        });

        // Apply TTS change button
        document.getElementById('apply-tts-change-btn')?.addEventListener('click', () => this.applyTTSChange());

        // Fetch Google voices button
        document.getElementById('fetch-voices-btn')?.addEventListener('click', () => this.loadGoogleVoices());

        // API key storage
        const apiKeyInput = document.getElementById('api-key');
        const savedKey = localStorage.getItem('openai-api-key');
        if (savedKey) {
            apiKeyInput.value = savedKey;
        }
        apiKeyInput.addEventListener('change', (e) => {
            localStorage.setItem('openai-api-key', e.target.value);
        });

        // Google API key storage
        const googleKeyInput = document.getElementById('google-api-key');
        const savedGoogleKey = localStorage.getItem('google-api-key');
        if (savedGoogleKey) {
            googleKeyInput.value = savedGoogleKey;
        }
        googleKeyInput.addEventListener('change', (e) => {
            localStorage.setItem('google-api-key', e.target.value);
        });

        // Initialize UI state
        this.toggleTTSProviderUI();
    }

    async showLibrary() {
        const books = await this.storageManager.getAllBooks();
        
        if (books.length === 0) {
            // No books yet, show upload section
            return;
        }

        const librarySection = document.getElementById('library-section');
        if (!librarySection) return;

        const libraryList = document.getElementById('library-list');
        libraryList.innerHTML = '';

        books.sort((a, b) => b.lastAccessed - a.lastAccessed);

        books.forEach(book => {
            const item = document.createElement('div');
            item.className = 'library-item';
            
            const info = document.createElement('div');
            info.className = 'library-item-info';
            
            const title = document.createElement('h3');
            title.textContent = book.title;
            
            const meta = document.createElement('p');
            const progress = Math.round((book.currentChunk / book.totalChunks) * 100);
            meta.textContent = `${progress}% complete • ${book.totalChunks} chunks • Last accessed: ${new Date(book.lastAccessed).toLocaleDateString()}`;
            
            info.appendChild(title);
            info.appendChild(meta);
            
            const actions = document.createElement('div');
            actions.className = 'library-item-actions';
            
            const resumeBtn = document.createElement('button');
            resumeBtn.textContent = 'Resume';
            resumeBtn.className = 'control-btn';
            resumeBtn.addEventListener('click', () => this.resumeBook(book.id));
            
            const deleteBtn = document.createElement('button');
            deleteBtn.textContent = 'Delete';
            deleteBtn.className = 'control-btn delete-btn';
            deleteBtn.addEventListener('click', async () => {
                if (confirm(`Delete "${book.title}"?`)) {
                    await this.storageManager.deleteBook(book.id);
                    this.showLibrary();
                }
            });
            
            actions.appendChild(resumeBtn);
            actions.appendChild(deleteBtn);
            
            item.appendChild(info);
            item.appendChild(actions);
            libraryList.appendChild(item);
        });

        // Show library section
        librarySection.classList.remove('hidden');
    }

    toggleTTSProviderUI() {
        const openaiSection = document.getElementById('openai-section');
        const googleSection = document.getElementById('google-section');
        
        if (this.ttsProvider === 'openai') {
            openaiSection?.classList.remove('hidden');
            googleSection?.classList.add('hidden');
        } else {
            // Google, Gemini Flash, and Gemini Pro all use the same Google section
            openaiSection?.classList.add('hidden');
            googleSection?.classList.remove('hidden');
        }
    }

    async loadGoogleVoices() {
        const apiKey = document.getElementById('google-api-key').value;
        if (!apiKey) {
            alert('Please enter your Google API key first');
            return;
        }

        const status = document.getElementById('voice-fetch-status');
        const voiceSelect = document.getElementById('google-voice');
        
        try {
            status.textContent = 'Fetching voices...';
            const tempClient = new GoogleTTSClient(apiKey, this.storageManager, 'temp');
            const voices = await tempClient.fetchVoices();
            
            // Filter for English Chirp 3 HD voices only (all en-XX variants)
            // Chirp voices follow pattern: xx-XX-Chirp3-HD-VoiceName
            this.googleVoices = voices.filter(v => 
                v.name.includes('Chirp3-HD') && 
                v.name.split('-').length === 5 && // Exact format: lang-REGION-Chirp3-HD-Name
                v.name.startsWith('en-') // Only English variants
            );
            
            // Populate dropdown
            voiceSelect.innerHTML = '';
            this.googleVoices.forEach(voice => {
                const option = document.createElement('option');
                option.value = voice.name;
                // Extract voice name and language code (e.g., "Enceladus (en-US)")
                const parts = voice.name.split('-');
                const voiceName = parts[parts.length - 1]; // Last part is voice name
                const langCode = parts.slice(0, 2).join('-'); // First two parts are lang code
                option.textContent = `${voiceName} (${langCode}, ${voice.ssmlGender || 'Neutral'})`;
                voiceSelect.appendChild(option);
            });
            
            // Also sync to playback dropdown
            this.syncGoogleVoicesToPlayback();
            
            status.textContent = `✓ Loaded ${this.googleVoices.length} voices`;
            setTimeout(() => { status.textContent = ''; }, 3000);
        } catch (error) {
            status.textContent = `Error: ${error.message}`;
            console.error(error);
        }
    }

    syncGoogleVoicesToPlayback() {
        const setupVoiceSelect = document.getElementById('google-voice');
        const playbackVoiceSelect = document.getElementById('playback-google-voice');
        
        if (!playbackVoiceSelect || !setupVoiceSelect) return;
        
        // Copy options from setup to playback
        playbackVoiceSelect.innerHTML = setupVoiceSelect.innerHTML;
        playbackVoiceSelect.value = setupVoiceSelect.value;
    }

    async applyTTSChange() {
        const newProvider = document.getElementById('playback-tts-provider').value;
        let apiKey, newClient;

        if (newProvider === 'openai') {
            apiKey = document.getElementById('api-key').value;
            if (!apiKey) {
                alert('Please enter your OpenAI API key');
                return;
            }
            newClient = new TTSClient(apiKey, this.storageManager, this.currentBookId);
        } else if (newProvider === 'google') {
            apiKey = document.getElementById('google-api-key').value;
            if (!apiKey) {
                alert('Please enter your Google API key');
                return;
            }
            newClient = new GoogleTTSClient(apiKey, this.storageManager, this.currentBookId);
            const selectedVoice = document.getElementById('playback-google-voice')?.value;
            if (selectedVoice) {
                newClient.voice = selectedVoice;
            }
        } else if (newProvider === 'gemini-flash' || newProvider === 'gemini-pro') {
            apiKey = document.getElementById('google-api-key').value;
            if (!apiKey) {
                alert('Please enter your Google API key');
                return;
            }
            const model = newProvider === 'gemini-flash' ? 'gemini-2.5-flash-preview-tts' : 'gemini-2.5-pro-preview-tts';
            newClient = new GeminiTTSClient(apiKey, this.storageManager, this.currentBookId, model);
            const selectedVoice = document.getElementById('playback-google-voice')?.value;
            if (selectedVoice) {
                // Extract just the voice name for Gemini
                newClient.voice = selectedVoice.split('-').pop();
            }
        }

        // Clear the old client's cache
        if (this.ttsClient) {
            this.ttsClient.clearCache();
        }

        // Update to new client
        this.ttsClient = newClient;
        this.ttsProvider = newProvider;
        
        // Update playback manager's client
        if (this.playbackManager) {
            this.playbackManager.ttsClient = newClient;
            // Clear generation promises so new chunks use new provider
            this.playbackManager.generationPromises.clear();
        }

        // Update book metadata with new provider
        const book = await this.storageManager.getBook(this.currentBookId);
        if (book) {
            await this.storageManager.saveBook(this.currentBookId, {
                ...book,
                ttsProvider: this.ttsProvider
            });
        }

        alert(`TTS provider changed to ${newProvider === 'openai' ? 'OpenAI TTS-1' : 'Google Chirp 3 HD'}. New chunks will use this provider.`);
    }

    async resumeBook(bookId) {
        const book = await this.storageManager.getBook(bookId);
        if (!book) return;

        this.currentBookId = bookId;
        this.currentBookTitle = book.title;
        this.chunks = book.chunks;
        this.chapters = book.chapters;
        
        // Use currently selected provider, not the saved one
        this.ttsProvider = document.getElementById('tts-provider')?.value || 'openai';

        let apiKey, ttsClient;
        
        if (this.ttsProvider === 'openai') {
            apiKey = document.getElementById('api-key').value;
            if (!apiKey) {
                alert('Please enter your OpenAI API key');
                return;
            }
            ttsClient = new TTSClient(apiKey, this.storageManager, this.currentBookId);
        } else {
            apiKey = document.getElementById('google-api-key').value;
            if (!apiKey) {
                alert('Please enter your Google API key');
                return;
            }
            ttsClient = new GoogleTTSClient(apiKey, this.storageManager, this.currentBookId);
            const selectedVoice = document.getElementById('google-voice')?.value;
            if (selectedVoice) {
                ttsClient.voice = selectedVoice;
            }
        }

        this.ttsClient = ttsClient;

        // Initialize playback manager
        this.playbackManager = new PlaybackManager(this.chunks, this.ttsClient, this.currentBookId);
        this.playbackManager.currentIndex = book.currentChunk || 0;
        this.playbackManager.generatedChunks = new Map(book.generatedChunks || []);

        // Render full text
        this.renderFullText();

        // Set playback TTS provider dropdown to match current selection
        const playbackProviderSelect = document.getElementById('playback-tts-provider');
        if (playbackProviderSelect) {
            playbackProviderSelect.value = this.ttsProvider;
            const googleVoiceSection = document.getElementById('playback-google-voice-section');
            
            if (this.ttsProvider === 'openai') {
                googleVoiceSection?.classList.add('hidden');
            } else {
                // Google, Gemini Flash, and Gemini Pro all use same voice selector
                googleVoiceSection?.classList.remove('hidden');
                if (this.ttsProvider === 'google') {
                    this.syncGoogleVoicesToPlayback();
                }
            }
        }

        // Hide library, show playback
        document.getElementById('library-section')?.classList.add('hidden');
        document.getElementById('upload-section').classList.remove('active');
        document.getElementById('selection-section').classList.add('hidden');
        document.getElementById('playback-section').classList.remove('hidden');
        document.getElementById('playback-section').classList.add('active');

        // Update UI
        this.playbackManager.updateUI();
    }

    async handleFileUpload(event) {
        const file = event.target.files[0];
        if (!file) return;

        const status = document.getElementById('upload-status');
        status.textContent = 'Parsing EPUB...';

        try {
            const parser = new EPUBParser(file);
            this.chapters = await parser.parse();
            
            // Generate book ID from filename and size
            this.currentBookId = `book-${file.name.replace(/[^a-z0-9]/gi, '-')}-${file.size}`;
            this.currentBookTitle = file.name.replace('.epub', '');
            
            status.textContent = `✓ Loaded ${this.chapters.length} chapters`;
            
            // Show chapter selection
            this.showChapterSelection();
        } catch (error) {
            status.textContent = `Error: ${error.message}`;
            console.error(error);
        }
    }

    showChapterSelection() {
        const chapterList = document.getElementById('chapter-list');
        chapterList.innerHTML = '';

        this.chapters.forEach((chapter, index) => {
            const label = document.createElement('label');
            label.className = 'chapter-item';
            
            const radio = document.createElement('input');
            radio.type = 'radio';
            radio.name = 'start-chapter';
            radio.value = index;
            radio.checked = index === 0;
            radio.addEventListener('change', () => {
                this.selectedChapter = index;
            });

            const text = document.createElement('span');
            text.textContent = `${index + 1}. ${chapter.title}`;

            label.appendChild(radio);
            label.appendChild(text);
            chapterList.appendChild(label);
        });

        // Show selection section
        document.getElementById('upload-section').classList.remove('active');
        document.getElementById('selection-section').classList.remove('hidden');
        document.getElementById('selection-section').classList.add('active');
    }

    async startNarration() {
        let apiKey, ttsClient;
        
        if (this.ttsProvider === 'openai') {
            apiKey = document.getElementById('api-key').value;
            if (!apiKey) {
                alert('Please enter your OpenAI API key');
                return;
            }
            ttsClient = new TTSClient(apiKey, this.storageManager, this.currentBookId);
        } else if (this.ttsProvider === 'google') {
            apiKey = document.getElementById('google-api-key').value;
            if (!apiKey) {
                alert('Please enter your Google API key');
                return;
            }
            ttsClient = new GoogleTTSClient(apiKey, this.storageManager, this.currentBookId);
            const selectedVoice = document.getElementById('google-voice')?.value;
            if (selectedVoice) {
                ttsClient.voice = selectedVoice;
            }
        } else if (this.ttsProvider === 'gemini-flash' || this.ttsProvider === 'gemini-pro') {
            apiKey = document.getElementById('google-api-key').value;
            if (!apiKey) {
                alert('Please enter your Google API key');
                return;
            }
            const model = this.ttsProvider === 'gemini-flash' ? 'gemini-2.5-flash-preview-tts' : 'gemini-2.5-pro-preview-tts';
            ttsClient = new GeminiTTSClient(apiKey, this.storageManager, this.currentBookId, model);
            const selectedVoice = document.getElementById('google-voice')?.value;
            if (selectedVoice) {
                // Extract just the voice name for Gemini
                ttsClient.voice = selectedVoice.split('-').pop();
            }
        }

        // Get text from selected chapter onwards
        const selectedChapters = this.chapters.slice(this.selectedChapter);
        
        // Create chunks per chapter with chapter metadata
        this.chunks = [];
        selectedChapters.forEach((chapter, chapterIndex) => {
            const chunker = new TextChunker(chapter.text, 30, 10);
            const chapterChunks = chunker.createChunks();
            
            // Add chapter metadata to each chunk
            chapterChunks.forEach((chunk, localIndex) => {
                this.chunks.push({
                    ...chunk,
                    chapterIndex: this.selectedChapter + chapterIndex,
                    chapterTitle: chapter.title,
                    isFirstInChapter: localIndex === 0,
                    isLastInChapter: localIndex === chapterChunks.length - 1
                });
            });
        });

        // Save book metadata
        await this.storageManager.saveBook(this.currentBookId, {
            title: this.currentBookTitle,
            chapters: this.chapters,
            chunks: this.chunks,
            totalChunks: this.chunks.length,
            currentChunk: 0,
            generatedChunks: [],
            selectedChapter: this.selectedChapter,
            ttsProvider: this.ttsProvider
        });

        this.ttsClient = ttsClient;

        // Initialize playback manager
        this.playbackManager = new PlaybackManager(this.chunks, this.ttsClient, this.currentBookId);
        this.playbackManager.loadState();

        // Render full text with chunk segments
        this.renderFullText();

        // Show playback section
        document.getElementById('library-section')?.classList.add('hidden');
        document.getElementById('selection-section').classList.remove('active');
        document.getElementById('playback-section').classList.remove('hidden');
        document.getElementById('playback-section').classList.add('active');

        // Update initial UI
        this.playbackManager.updateUI();
    }

    renderFullText() {
        const fullText = document.getElementById('full-text');
        fullText.innerHTML = '';

        // Group chunks by chapter
        const chapterGroups = {};
        this.chunks.forEach((chunk, index) => {
            if (!chapterGroups[chunk.chapterIndex]) {
                chapterGroups[chunk.chapterIndex] = {
                    title: chunk.chapterTitle,
                    chunks: []
                };
            }
            chapterGroups[chunk.chapterIndex].chunks.push({ chunk, index });
        });

        // Create chapter sections
        Object.keys(chapterGroups).forEach(chapterIndex => {
            const chapterData = chapterGroups[chapterIndex];
            
            // Chapter header
            const chapterHeader = document.createElement('div');
            chapterHeader.className = 'chapter-header';
            chapterHeader.textContent = chapterData.title;
            chapterHeader.dataset.chapterIndex = chapterIndex;
            
            // Chapter content (collapsed by default except current chapter)
            const chapterContent = document.createElement('div');
            chapterContent.className = 'chapter-content';
            chapterContent.dataset.chapterIndex = chapterIndex;
            
            const currentChapter = this.chunks[this.playbackManager.currentIndex]?.chapterIndex;
            if (chapterIndex != currentChapter) {
                chapterContent.classList.add('hidden');
            }
            
            // Toggle chapter visibility on header click
            chapterHeader.addEventListener('click', () => {
                chapterContent.classList.toggle('hidden');
            });
            
            // Add chunks for this chapter
            chapterData.chunks.forEach(({ chunk, index }) => {
                const segment = document.createElement('div');
                segment.className = 'chunk-segment';
                segment.textContent = chunk.text;
                segment.dataset.chunkIndex = index;
                
                segment.addEventListener('click', () => {
                    this.playbackManager.currentIndex = index;
                    this.playbackManager.updateUI();
                });

                chapterContent.appendChild(segment);
            });
            
            fullText.appendChild(chapterHeader);
            fullText.appendChild(chapterContent);
        });

        fullText.dataset.chunksRendered = 'true';
        
        // Initial UI update to show badges
        this.playbackManager.updateUI();
    }

    togglePlayPause() {
        if (!this.playbackManager) return;

        if (this.playbackManager.isPlaying) {
            this.playbackManager.pause();
        } else {
            this.playbackManager.play();
        }
    }
}

// Initialize app
window.app = new AudioBookApp();
