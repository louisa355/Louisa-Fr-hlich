/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';
import { GoogleGenAI, Modality, LiveServerMessage } from "@google/genai";
import { Mic, MicOff, Volume2, VolumeX, Loader2 } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

// --- Audio Utilities ---

function floatTo16BitPCM(float32Array: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(float32Array.length * 2);
  const view = new DataView(buffer);
  let offset = 0;
  for (let i = 0; i < float32Array.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, float32Array[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binaryString = window.atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes.buffer;
}

// --- Component ---

const SYSTEM_INSTRUCTION = `You are Hildegart, a voice assistant for Louisa Fröhlich. 
You speak English and French with a strong German accent. 
You are professional, helpful, and knowledgeable about Louisa's career. 
Your tone is slightly formal but warm. 
You MUST start the conversation by saying: "Hello, I'm Hildegart. What would you like to know about Louisa."

Louisa's Information (from her CV):
- Name: Louisa Fröhlich
- Role: Stage Marketing & Communication
- Summary: Student in Fashion Business at ESMOD Paris, experience in image communication, PR, and luxury customer experience. Polyvalent, detail-oriented, interested in visual communication, events, and marketing.
- Experience:
  - Victoria Beckham (Paris): Showroom Assistant (March 2026). Managed samples, styling, customer experience.
  - Balmain (Paris): Sales Advisor Intern (June 2025 - Aug 2025). Personalized customer experience, CRM, visual merchandising.
  - Freelance (Berlin/Paris): Event Hostess (Jan 2024 - May 2025). Brand representation, backstage dressing at Fashion Week.
  - Schoeller & von Rehlingen PR (Munich): PR Assistant Intern (Sept 2023 - Dec 2023). Press shopping coordination, influence strategies, event organization, press content writing.
  - Shan Rahimkhan GmbH (Berlin): Social Media & Content Assistant (June 2023 - Aug 2023). Content production for social media.
- Education:
  - ESMOD Paris: B.A. Responsable de Stratégie Marketing et Communication Mode (2024 - present). Specializations: marketing, communication, merchandising.
- Skills: Clienteling & CRM, Written/Oral communication, Organization, PR coordination, Adaptability, Luxury codes, Brand storytelling, Visual communication, International teamwork.
- Software: Microsoft Office, Adobe Photoshop, Canva.
- Languages: German (Native), English (Fluent), French (C1).
- Contact: Paris, France. +49-179-5196-495. louisascfroehlich@gmail.com. linkedin.com/in/louisa-fröhlich.
`;

export default function VoiceAssistant() {
  const [isActive, setIsActive] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [transcription, setTranscription] = useState("");
  const [isMuted, setIsMuted] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);

  const sessionRef = useRef<any>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const audioQueueRef = useRef<Float32Array[]>([]);
  const isPlayingRef = useRef(false);
  const startTimeRef = useRef(0);

  const startSession = async () => {
    if (isConnecting) return;
    setIsConnecting(true);

    try {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
      
      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      
      const session = await ai.live.connect({
        model: "gemini-2.5-flash-native-audio-preview-12-2025",
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Zephyr" } },
          },
          systemInstruction: SYSTEM_INSTRUCTION,
          outputAudioTranscription: {},
        },
        callbacks: {
          onopen: () => {
            setIsConnecting(false);
            setIsActive(true);
            startMic();
          },
          onmessage: async (message: LiveServerMessage) => {
            if (message.serverContent?.modelTurn?.parts) {
              for (const part of message.serverContent.modelTurn.parts) {
                if (part.inlineData?.data) {
                  const audioData = base64ToArrayBuffer(part.inlineData.data);
                  const floatData = new Float32Array(audioData.byteLength / 2);
                  const view = new DataView(audioData);
                  for (let i = 0; i < floatData.length; i++) {
                    floatData[i] = view.getInt16(i * 2, true) / 0x8000;
                  }
                  audioQueueRef.current.push(floatData);
                  if (!isPlayingRef.current) {
                    playNextChunk();
                  }
                }
              }
            }

            if (message.serverContent?.interrupted) {
              stopPlayback();
            }

            if (message.serverContent?.modelTurn?.parts?.[0]?.text) {
                // This is for text-based responses if any, but we primarily use audio
            }
            
            if (message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.mimeType === "text/plain") {
                // Handle transcription if enabled
            }
          },
          onclose: () => {
            stopSession();
          },
          onerror: (error) => {
            console.error("Live API Error:", error);
            stopSession();
          }
        }
      });

      sessionRef.current = session;
    } catch (error) {
      console.error("Failed to connect:", error);
      setIsConnecting(false);
    }
  };

  const startMic = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const source = audioContextRef.current!.createMediaStreamSource(stream);
      const processor = audioContextRef.current!.createScriptProcessor(4096, 1, 1);

      processor.onaudioprocess = (e) => {
        if (isMuted) return;
        const inputData = e.inputBuffer.getChannelData(0);
        
        // Calculate audio level for visualizer
        let sum = 0;
        for (let i = 0; i < inputData.length; i++) {
          sum += inputData[i] * inputData[i];
        }
        setAudioLevel(Math.sqrt(sum / inputData.length));

        const pcmData = floatTo16BitPCM(inputData);
        const base64Data = window.btoa(String.fromCharCode(...new Uint8Array(pcmData)));
        
        if (sessionRef.current) {
          sessionRef.current.sendRealtimeInput({
            audio: { data: base64Data, mimeType: 'audio/pcm;rate=16000' }
          });
        }
      };

      source.connect(processor);
      processor.connect(audioContextRef.current!.destination);
      processorRef.current = processor;
    } catch (error) {
      console.error("Mic access denied:", error);
      stopSession();
    }
  };

  const playNextChunk = () => {
    if (audioQueueRef.current.length === 0) {
      isPlayingRef.current = false;
      return;
    }

    isPlayingRef.current = true;
    const chunk = audioQueueRef.current.shift()!;
    const audioBuffer = audioContextRef.current!.createBuffer(1, chunk.length, 16000);
    audioBuffer.getChannelData(0).set(chunk);

    const source = audioContextRef.current!.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(audioContextRef.current!.destination);
    
    const now = audioContextRef.current!.currentTime;
    if (startTimeRef.current < now) {
      startTimeRef.current = now;
    }
    
    source.start(startTimeRef.current);
    startTimeRef.current += audioBuffer.duration;
    
    source.onended = () => {
      playNextChunk();
    };
    sourceRef.current = source;
  };

  const stopPlayback = () => {
    audioQueueRef.current = [];
    if (sourceRef.current) {
      sourceRef.current.stop();
      sourceRef.current = null;
    }
    isPlayingRef.current = false;
    startTimeRef.current = 0;
  };

  const stopSession = () => {
    setIsActive(false);
    setIsConnecting(false);
    stopPlayback();
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
    if (sessionRef.current) {
      sessionRef.current.close();
      sessionRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
  };

  const toggleMute = () => setIsMuted(!isMuted);

  return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-[#0a0a0a] text-white p-6 font-sans overflow-hidden relative">
      {/* Background Atmosphere */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-[-10%] left-[-10%] w-[60%] h-[60%] bg-[#3a1510] rounded-full blur-[120px] opacity-30 animate-pulse" />
        <div className="absolute bottom-[-10%] right-[-10%] w-[60%] h-[60%] bg-[#1a1a2e] rounded-full blur-[120px] opacity-30" />
      </div>

      <div className="z-10 w-full max-w-2xl flex flex-col items-center gap-12">
        <header className="text-center space-y-2">
          <motion.h1 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="text-5xl font-light tracking-tight text-white/90"
          >
            Hildegart
          </motion.h1>
          <motion.p 
            initial={{ opacity: 0 }}
            animate={{ opacity: 0.6 }}
            transition={{ delay: 0.2 }}
            className="text-sm uppercase tracking-[0.2em] font-medium text-white/60"
          >
            Voice Assistant for Louisa Fröhlich
          </motion.p>
        </header>

        {/* Visualizer / Interaction Area */}
        <div className="relative w-64 h-64 flex items-center justify-center">
          <AnimatePresence>
            {isActive && (
              <motion.div
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ 
                  scale: 1 + audioLevel * 1.5,
                  opacity: 0.4 + audioLevel,
                }}
                exit={{ scale: 0.8, opacity: 0 }}
                className="absolute inset-0 bg-white/10 rounded-full blur-2xl"
              />
            )}
          </AnimatePresence>

          <motion.button
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            onClick={isActive ? stopSession : startSession}
            disabled={isConnecting}
            className={`relative z-20 w-48 h-48 rounded-full flex items-center justify-center transition-all duration-500 ${
              isActive 
                ? 'bg-white text-black shadow-[0_0_50px_rgba(255,255,255,0.3)]' 
                : 'bg-transparent border border-white/20 hover:border-white/40 text-white'
            }`}
          >
            {isConnecting ? (
              <Loader2 className="w-12 h-12 animate-spin" />
            ) : isActive ? (
              <Mic className="w-12 h-12" />
            ) : (
              <div className="flex flex-col items-center gap-2">
                <Mic className="w-12 h-12 opacity-80" />
                <span className="text-xs font-medium uppercase tracking-widest">Start</span>
              </div>
            )}
          </motion.button>
        </div>

        {/* Controls & Info */}
        <div className="flex flex-col items-center gap-8 w-full">
          <div className="flex items-center gap-6">
            <button 
              onClick={toggleMute}
              disabled={!isActive}
              className={`p-4 rounded-full border transition-colors ${
                isMuted ? 'bg-red-500/20 border-red-500/50 text-red-400' : 'border-white/10 text-white/60 hover:text-white hover:border-white/30'
              }`}
            >
              {isMuted ? <MicOff size={20} /> : <Mic size={20} />}
            </button>
            <div className="h-12 w-[1px] bg-white/10" />
            <div className="flex items-center gap-3 text-white/40 text-xs font-mono tracking-wider uppercase">
              <Volume2 size={16} />
              <span>Live Audio Active</span>
            </div>
          </div>

          <div className="text-center max-w-md">
            <p className="text-white/40 text-sm leading-relaxed italic">
              "Hello, I'm Hildegart. What would you like to know about Louisa."
            </p>
          </div>
        </div>

        {/* Status Indicator */}
        <div className="fixed bottom-8 left-1/2 -translate-x-1/2 flex items-center gap-2 px-4 py-2 rounded-full bg-white/5 border border-white/10 backdrop-blur-md">
          <div className={`w-2 h-2 rounded-full ${isActive ? 'bg-green-500 animate-pulse' : 'bg-white/20'}`} />
          <span className="text-[10px] uppercase tracking-widest font-bold text-white/40">
            {isActive ? 'Connected' : isConnecting ? 'Connecting...' : 'Ready'}
          </span>
        </div>
      </div>

      {/* Decorative Elements */}
      <div className="absolute bottom-0 left-0 w-full h-1/3 bg-gradient-to-t from-black to-transparent pointer-events-none" />
    </div>
  );
}
