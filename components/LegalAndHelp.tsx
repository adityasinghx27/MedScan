
import React, { useState } from 'react';
import { useLang } from '../services/i18n.tsx';

type Tab = 'FAQ' | 'ABOUT' | 'PRIVACY' | 'TERMS';

const LegalAndHelp: React.FC = () => {
  const [activeTab, setActiveTab] = useState<Tab>('FAQ');
  const { lang } = useLang(); const hi = lang === 'hi';

  const [shareMsg, setShareMsg] = useState('');
  const handleShare = async () => {
      const url = 'https://www.medilq.xyz/?ref=share';
      const shareData = {
          title: 'MediIQ',
          text: hi ? 'MediIQ try karo — dawaai scan karke Hindi me samjho, reminder lagao. Bilkul free hai ❤️' : 'Try MediIQ — scan a medicine, understand it in simple words, set reminders. Completely free ❤️',
          url,
      };
      try {
          if (navigator.share) { await navigator.share(shareData); return; }
          throw new Error('no-share');
      } catch (e: any) {
          if (e?.name === 'AbortError') return; // user ne share band kiya
          try {
              await navigator.clipboard.writeText(`${shareData.text} ${url}`);
              setShareMsg('Link copy ho gaya ✓ Ab WhatsApp par paste karke bhejo.');
          } catch {
              const ta = document.createElement('textarea');
              ta.value = `${shareData.text} ${url}`; document.body.appendChild(ta); ta.select();
              const ok = document.execCommand('copy'); ta.remove();
              setShareMsg(ok ? 'Link copy ho gaya ✓' : `Link ye hai: ${url}`);
          }
      }
  };

  return (
    <div className="p-6 pb-24 animate-fade-in-up">
      <h2 className="text-2xl font-bold text-gray-900 mb-6">{hi ? 'Madad aur jaankari' : 'Help & Legal'}</h2>

      {/* Share Card */}
      <div className="bg-gradient-to-r from-teal-500 to-emerald-600 rounded-2xl p-5 text-white shadow-lg mb-8 relative overflow-hidden">
         <div className="relative z-10">
             <h3 className="font-bold text-lg mb-1">{hi ? 'Parivaar ko bhejo ❤️' : 'Share with Family ❤️'}</h3>
             <p className="text-teal-100 text-sm mb-3">{hi ? 'Mummy-papa, dada-dadi ko dawaai surakshit tareeke se lene me madad karo.' : 'Help your parents or grandparents take medicines safely.'}</p>
             <button 
                onClick={handleShare}
                className="bg-white text-teal-700 px-4 py-2 rounded-lg font-bold text-sm shadow-md hover:bg-gray-100"
             >
                 {hi ? 'App ka link bhejo' : 'Share App Link'}
             </button>
             <a href={`https://wa.me/?text=${encodeURIComponent((hi ? 'MediIQ try karo — dawaai scan karke Hindi me samjho, reminder lagao. Bilkul free hai: ' : 'Try MediIQ — scan a medicine and understand it in simple words. Completely free: ') + 'https://www.medilq.xyz/?ref=whatsapp')}`} target="_blank" rel="noopener noreferrer" className="ml-2 inline-block bg-[#25D366] text-white px-4 py-2 rounded-lg font-bold text-sm shadow-md">
                 WhatsApp
             </a>
             {shareMsg && <p className="text-sm font-bold mt-3">{shareMsg}</p>}
         </div>
         <div className="absolute -right-4 -bottom-4 opacity-20 text-8xl">🏥</div>
      </div>

      {/* Tabs */}
      <div className="flex space-x-2 mb-6 border-b border-gray-200">
          {(['FAQ', 'ABOUT', 'PRIVACY', 'TERMS'] as Tab[]).map(tab => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                className={`pb-2 px-2 text-sm font-bold transition-colors ${activeTab === tab ? 'text-teal-700 border-b-2 border-teal-600' : 'text-gray-600'}`}
              >
                  {tab === 'PRIVACY' ? 'Privacy' : tab === 'TERMS' ? 'Terms' : tab === 'ABOUT' ? 'About & Contact' : 'FAQ'}
              </button>
          ))}
      </div>

      <div className="bg-white rounded-2xl p-5 shadow-sm border border-gray-100 min-h-[300px]">
          
          {activeTab === 'FAQ' && (
              <div className="space-y-4">
                  <div className="border-b border-gray-100 pb-3">
                      <h4 className="font-bold text-gray-800 text-sm">Is this app safe?</h4>
                      <p className="text-gray-600 text-xs mt-1">Yes. We use advanced AI to analyze medicine labels. However, AI can make mistakes, so always verify with a doctor.</p>
                  </div>
                  <div className="border-b border-gray-100 pb-3">
                      <h4 className="font-bold text-gray-800 text-sm">Is this free?</h4>
                      <p className="text-gray-600 text-xs mt-1">Yes. All MediIQ features are free to use — scanning, reminders, detailed safety reports, diet plans and Doctor AI included.</p>
                  </div>
                  <div className="border-b border-gray-100 pb-3">
                      <h4 className="font-bold text-gray-800 text-sm">Does this replace a doctor? ❌</h4>
                      <p className="text-gray-600 text-xs mt-1">No. This app is an information aid only. Never ignore professional medical advice because of something you read on this app.</p>
                  </div>
              </div>
          )}

          {activeTab === 'ABOUT' && (
              <div className="text-sm text-gray-700 space-y-3 leading-relaxed">
                  <h4 className="font-bold text-gray-900">About MediIQ</h4>
                  <p>MediIQ is an AI health companion that helps you understand medicines, set intake reminders for your family, check expiry dates, and find nearby medical stores.</p>
                  <p><strong>Important:</strong> MediIQ provides health information only. It is not a doctor, pharmacist, or a substitute for professional medical advice, diagnosis, or treatment. Always confirm medicine decisions with a qualified healthcare professional, and call your local emergency number in an emergency.</p>
                  <h4 className="font-bold text-gray-900 pt-2">Contact</h4>
                  <p>Questions, corrections, or feedback? Use the feedback form below on this page — that is the fastest way to reach the MediIQ team.</p>
              </div>
          )}

          {activeTab === 'PRIVACY' && (
              <div className="text-sm text-gray-700 space-y-3 leading-relaxed">
                  <h4 className="font-bold text-gray-900">Privacy Policy</h4>
                  <p><strong>1. Images you scan:</strong> Medicine and skin photos you upload are sent for AI analysis (Google Gemini) so MediIQ can identify the medicine. They are not sold or used for advertising.</p>
                  <p><strong>2. Guest mode:</strong> If you continue as a guest, reminders, cabinet items, family profiles and chat history are stored only in your browser's local storage on this device.</p>
                  <p><strong>3. Signed-in mode:</strong> If you sign in with Google, your reminders, scan history, cabinet and chat are stored in your account (Firebase/Firestore) so they sync across devices. Deleting items in the app deletes them from your account.</p>
                  <p><strong>4. Location:</strong> Nearby-store search uses your device location only when you allow it, to find pharmacies near you. MediIQ does not track your location in the background.</p>
                  <p><strong>5. Third parties:</strong> AI analysis uses Google Gemini; maps and store data may come from Google Maps or OpenStreetMap. Data sent to those services is subject to their privacy terms.</p>
                  <p className="font-bold text-teal-700">🛡️ Your health data is private. Never share one-time codes or passwords with anyone claiming to be from MediIQ.</p>
              </div>
          )}

          {activeTab === 'TERMS' && (
              <div className="text-sm text-gray-700 space-y-3 leading-relaxed">
                  <h4 className="font-bold text-gray-900">Terms of Service</h4>
                  <p><strong>1. Information only:</strong> MediIQ provides health information for educational purposes only. It is not a substitute for professional medical advice, diagnosis, or treatment, and using it does not create a doctor–patient relationship.</p>
                  <p><strong>2. AI can be wrong:</strong> Medicine packaging varies and AI analysis can make mistakes. Always read the label yourself and confirm dosage, interactions and expiry with a pharmacist or doctor before taking any medicine.</p>
                  <p><strong>3. Emergency:</strong> In a medical emergency, call your local emergency number or go to the nearest hospital immediately. Do not wait for an AI answer.</p>
                  <p><strong>4. Free to use:</strong> MediIQ features are available free of charge. There is no paid plan or in-app purchase.</p>
                  <p><strong>5. Fair use:</strong> Do not misuse MediIQ to harm others or to obtain medicines unlawfully. Features may change as the app improves.</p>
              </div>
          )}
      </div>

      {/* Feedback Section */}
      <div className="mt-12 text-center">
        <h3 className="text-lg font-bold text-gray-800 mb-4">Help us improve MediIQ AI</h3>
        <div className="w-full max-w-lg mx-auto bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
            <iframe
              title="MediIQ feedback form"
              src="https://docs.google.com/forms/d/e/1FAIpQLSd7pyqVAUUfo1P-f4fPAE9ySkAzDUXqCyFrznJnYVp04wUAgQ/viewform?embedded=true" 
              width="100%" 
              height="760"
              className="block w-full"
              frameBorder="0" 
              marginHeight={0}
              marginWidth={0}
            >
              Loading…
            </iframe>
        </div>
      </div>

      <div className="mt-8 text-center">
          <p className="text-[11px] font-semibold text-gray-600">
              MediIQ AI v1.0.1 <br/>
              Made with ❤️ for safety.
          </p>
      </div>

    </div>
  );
};

export default LegalAndHelp;