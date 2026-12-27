
import React, { useState } from 'react';
import { FamilyMember, AgeGroup, Gender, Language, User } from '../types';
import { useLang, LangToggle } from '../services/i18n.tsx';

interface ProfileProps {
  familyMembers: FamilyMember[];
  onSaveMember: (member: FamilyMember) => void;
  onRemoveMember: (id: string) => void;
  user: User | null;
  onLogin: () => void;
  onLogout: () => void;
}

const Profile: React.FC<ProfileProps> = ({ familyMembers, onSaveMember, onRemoveMember, user, onLogin, onLogout }) => {
  const { t, lang: uiLang, largeText, setLargeText } = useLang(); const hi = uiLang === 'hi';
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  
  const [name, setName] = useState('');
  const [age, setAge] = useState<AgeGroup>('adult');
  const [gender, setGender] = useState<Gender>('male');
  const [lang, setLang] = useState<Language>('english');

  const openAddModal = () => {
    setEditingId(null);
    setName('');
    setAge('adult');
    setGender('male');
    setLang('english');
    setShowModal(true);
  };

  const openEditModal = (member: FamilyMember) => {
    setEditingId(member.id);
    setName(member.name);
    setAge(member.ageGroup);
    setGender(member.gender);
    setLang(member.language);
    setShowModal(true);
  };

  const handleSave = () => {
    if (!name.trim()) return;
    
    if (editingId) {
        const existing = familyMembers.find(m => m.id === editingId);
        if (existing) {
            onSaveMember({ ...existing, name: name.trim(), ageGroup: age, gender, language: lang });
        }
    } else {
        const avatars = ['🧑', '👧', '👶', '👵', '👴', '👲'];
        const newMember: FamilyMember = {
          id: crypto.randomUUID(),
          name: name.trim(),
          ageGroup: age,
          gender,
          isPregnant: false,
          isBreastfeeding: false,
          language: lang,
          avatar: avatars[Math.floor(Math.random() * avatars.length)]
        };
        onSaveMember(newMember);
    }
    setShowModal(false);
  };

  const removeMember = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (id === 'me') return;
    onRemoveMember(id);
  };

  return (
    <div className="p-6 pb-24 animate-fade-in-up">
        <h2 className="text-2xl font-bold text-gray-900 mb-6">{hi ? 'Meri profile' : 'Health Profile'}</h2>

        <div className="bg-white rounded-3xl p-6 shadow-xl border border-gray-100 mb-8 text-center relative overflow-hidden">
            <div className="absolute top-0 left-0 w-full h-28 bg-gradient-to-r from-teal-500 to-emerald-600"></div>
            <div className="relative z-10 -mt-2">
                <div className="w-24 h-24 rounded-full border-4 border-white shadow-lg mx-auto bg-gray-200 flex items-center justify-center overflow-hidden bg-white">
                    {user?.photoURL ? (
                      <img src={user.photoURL} alt="User" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                    ) : (
                      <span className="text-4xl">👤</span>
                    )}
                </div>
                <h3 className="text-xl font-bold mt-3 text-gray-800">{user?.displayName || (hi ? 'Guest' : 'Guest User')}</h3>
                
                <div className="mt-6">
                  {user ? (
                    <button onClick={onLogout} className="text-rose-500 text-xs font-black uppercase tracking-widest bg-rose-50 px-6 py-3 rounded-xl hover:bg-rose-100 transition-colors">
                      {hi ? 'Logout karo' : 'Sign Out'}
                    </button>
                  ) : (
                    <button onClick={onLogin} className="flex items-center justify-center space-x-2 mx-auto bg-slate-900 text-white px-6 py-3 rounded-xl shadow-lg active:scale-95 transition-all w-full max-w-xs">
                        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/></svg>
                        <span className="text-xs font-black uppercase tracking-widest">{t('continueGoogle')}</span>
                    </button>
                  )}
                </div>
            </div>
        </div>

        <div className="bg-white rounded-3xl p-5 shadow-sm border border-slate-100 mb-8 space-y-4">
            <h4 className="text-sm font-black text-slate-900 uppercase tracking-wider">{t('settings')}</h4>
            <div className="flex items-center justify-between gap-3">
              <span className="font-bold text-slate-700 text-sm">{t('language')}</span>
              <LangToggle />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="font-bold text-slate-700 text-sm">{t('largeText')}</span>
              <button onClick={() => setLargeText(!largeText)} aria-pressed={largeText}
                className={`w-14 h-8 rounded-full p-1 transition-colors ${largeText ? 'bg-teal-600' : 'bg-slate-200'}`}>
                <span className={`block w-6 h-6 bg-white rounded-full shadow transition-transform ${largeText ? 'translate-x-6' : ''}`}></span>
              </button>
            </div>
            <p className="text-xs text-slate-500 leading-relaxed">{t('disclaimer')}</p>
        </div>

        <div className="mb-8">
            <div className="flex justify-between items-center mb-4">
              <h4 className="text-sm font-black text-slate-900 uppercase tracking-wider">{hi ? 'Ghar wale' : 'Family Profiles'}</h4>
              <button onClick={openAddModal} className="text-[10px] font-black text-teal-600 uppercase tracking-widest bg-teal-50 px-3 py-1.5 rounded-lg border border-teal-100">{hi ? '+ Jodo' : '+ Add'}</button>
            </div>
            <div className="grid grid-cols-2 gap-4">
              {familyMembers.map(member => (
                <div 
                  key={member.id} 
                  onClick={() => openEditModal(member)}
                  className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm relative group cursor-pointer hover:border-teal-200 transition-colors"
                >
                  <div className="text-3xl mb-2">{member.avatar}</div>
                  <h5 className="font-bold text-slate-800 text-sm truncate">{member.name}</h5>
                  <p className="text-[8px] font-black text-slate-400 uppercase tracking-widest mt-1">{member.ageGroup} • {member.gender}</p>
                  <p className="text-[8px] font-black text-slate-300 uppercase tracking-widest mt-0.5">{member.language}</p>
                  
                  <div className="absolute top-2 right-2 flex space-x-1">
                    <button onClick={(e) => { e.stopPropagation(); openEditModal(member); }} className="p-2 text-slate-500 hover:text-teal-600 bg-slate-50 rounded-lg" aria-label="Edit">
                       <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                    </button>
                    {member.id !== 'me' && (
                      <button onClick={(e) => removeMember(member.id, e)} className="p-2 text-slate-500 hover:text-rose-600 bg-slate-50 rounded-lg" aria-label="Delete">
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
        </div>

        {showModal && (
          <div className="fixed inset-0 z-[200] bg-slate-900/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
            <div className="bg-white rounded-t-[2.5rem] sm:rounded-[2.5rem] w-full max-w-sm p-8 shadow-2xl animate-slide-up">
              <h3 className="text-xl font-black text-slate-900 mb-6">{editingId ? 'Edit Profile' : 'New Profile'}</h3>
              <div className="space-y-5">
                <div className="space-y-2">
                    <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Name</label>
                    <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Grandma" className="w-full bg-slate-50 p-4 rounded-xl border border-slate-100 font-bold" />
                </div>
                
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Age</label>
                    <select value={age} onChange={(e) => setAge(e.target.value as AgeGroup)} className="w-full bg-slate-50 p-4 rounded-xl font-bold border border-slate-100">
                      <option value="child">Child</option><option value="adult">Adult</option><option value="senior">Senior</option>
                    </select>
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Gender</label>
                    <select value={gender} onChange={(e) => setGender(e.target.value as Gender)} className="w-full bg-slate-50 p-4 rounded-xl font-bold border border-slate-100">
                      <option value="male">Male</option><option value="female">Female</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-2">
                    <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">AI Language</label>
                    <select value={lang} onChange={(e) => setLang(e.target.value as Language)} className="w-full bg-slate-50 p-4 rounded-xl font-bold border border-slate-100">
                      <option value="english">English</option><option value="hindi">Hindi</option><option value="hinglish">Hinglish</option>
                    </select>
                </div>

                <div className="flex space-x-3 pt-4">
                  <button onClick={() => setShowModal(false)} className="flex-1 bg-slate-100 text-slate-500 py-4 rounded-2xl font-black text-xs uppercase">Cancel</button>
                  <button onClick={handleSave} className="flex-[2] bg-teal-600 text-white py-4 rounded-2xl font-black text-xs uppercase shadow-lg shadow-teal-600/20">Save Profile</button>
                </div>
              </div>
            </div>
          </div>
        )}
    </div>
  );
};

export default Profile;
