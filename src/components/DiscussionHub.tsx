import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Trash2, Search, Filter, AlertCircle, Sparkles, X, RefreshCw,
  MessageSquare, MessageCircle, ThumbsUp, Send, UserCheck,
  Users, PlusCircle, MessageCirclePlus, LogIn, Lock, Bell, CheckCheck, Bot
} from 'lucide-react';
import SEO from './SEO';
import { db, auth } from '../services/firebaseConfig';
import {
  collection, doc, setDoc, addDoc, updateDoc, deleteDoc,
  onSnapshot, serverTimestamp, arrayUnion, arrayRemove,
  query, where, limit
} from 'firebase/firestore';
import { onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';
import { generateContent } from '../services/aiService';
import { getAuthHeaders } from '../lib/authHeaders';
import { getApiUrl } from '../services/utils';

export interface DiscussionComment {
  id: string;
  author: string;
  authorId?: string;
  text: string;
  timestamp: string;
  isAi?: boolean;
  createdAt?: any;
}

export interface DiscussionPost {
  id: string;
  title: string;
  category: 'General Advice' | 'Subject Combination' | 'PDF Requests & Notes' | 'Post-UTME Prep' | 'CAPS & Clearance';
  author: string;
  authorId?: string;
  timestamp: string;
  content: string;
  upvotes: number;
  likedBy?: string[];
  userUpvoted?: boolean;
  comments: DiscussionComment[];
  targetSchool?: string;
  createdAt?: any;
}

export interface DiscussionNotification {
  id: string;
  recipientUid: string;
  senderName: string;
  discussionId: string;
  discussionTitle: string;
  text: string;
  createdAt: string;
  read: boolean;
}

interface DiscussionHubProps {
  user?: any;
  onLoginRequest?: () => void;
  embedded?: boolean;
}

const LOCAL_STORAGE_DISCUSSIONS_KEY = 'campusai_pdf_store_discussions_v2';
const LOCAL_STORAGE_NOTIFS_KEY = 'campusai_user_notifications_v2';

export const DiscussionHub: React.FC<DiscussionHubProps> = ({ user: propUser, onLoginRequest, embedded = false }) => {
  const [authUser, setAuthUser] = useState<FirebaseUser | null>(null);
  const [authReady, setAuthReady] = useState(false);

  // Discussion Hub States
  const [discussions, setDiscussions] = useState<DiscussionPost[]>([]);
  const [discussionSearch, setDiscussionSearch] = useState('');
  const [selectedDiscussionCategory, setSelectedDiscussionCategory] = useState<string>('All');
  const [isNewDiscussionModalOpen, setIsNewDiscussionModalOpen] = useState(false);

  // New Discussion Form
  const [discTitle, setDiscTitle] = useState('');
  const [discCategory, setDiscCategory] = useState<DiscussionPost['category']>('General Advice');
  const [discAuthor, setDiscAuthor] = useState('');
  const [discSchool, setDiscSchool] = useState('');
  const [discContent, setDiscContent] = useState('');
  const [discError, setDiscError] = useState('');

  // Active Discussion Thread View / Comments
  const [expandedDiscId, setExpandedDiscId] = useState<string | null>(null);
  const [replyAuthor, setReplyAuthor] = useState('');
  const [replyText, setReplyText] = useState('');

  // Notifications & AI Advisor States
  const [notifications, setNotifications] = useState<DiscussionNotification[]>([]);
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [aiThinkingPostId, setAiThinkingPostId] = useState<string | null>(null);
  const [toastNotif, setToastNotif] = useState<DiscussionNotification | null>(null);

  // Delete Target Modal State
  const [deleteTarget, setDeleteTarget] = useState<{
    type: 'discussion' | 'comment';
    id: string;
    discussionId?: string;
    title: string;
  } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Listen to Auth State
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (usr) => {
      setAuthUser(usr);
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  // Compute active logged-in user info
  const activeUser = authUser || propUser;
  const isUserLoggedIn = !!activeUser;
  const loggedInUid = activeUser?.uid || 'guest-user';
  const defaultDisplayName = activeUser?.displayName || (activeUser?.email ? activeUser.email.split('@')[0] : '');

  // Keep author state auto-filled with logged-in user name
  useEffect(() => {
    if (defaultDisplayName) {
      if (!discAuthor) setDiscAuthor(defaultDisplayName);
      if (!replyAuthor) setReplyAuthor(defaultDisplayName);
    }
  }, [defaultDisplayName]);

  const loadStoredDiscussions = () => {
    try {
      const stored = localStorage.getItem(LOCAL_STORAGE_DISCUSSIONS_KEY);
      if (stored) {
        const parsed: DiscussionPost[] = JSON.parse(stored);
        const filtered = parsed.filter(d => !d.authorId?.startsWith('system-demo') && d.id !== 'disc-1' && d.id !== 'disc-2' && d.id !== 'disc-3');
        setDiscussions(filtered);
      } else {
        setDiscussions([]);
      }
    } catch {
      setDiscussions([]);
    }
  };

  // Sync Discussions from Firestore + LocalStorage fallback
  useEffect(() => {
    let unsubscribeFirestore: (() => void) | null = null;

    try {
      const q = query(collection(db, 'discussions'), limit(50));
      unsubscribeFirestore = onSnapshot(q, (snapshot) => {
        if (!snapshot.empty) {
          const loadedPosts: DiscussionPost[] = snapshot.docs
            .map(docSnap => {
              const d = docSnap.data();
              const likedBy: string[] = d.likedBy || [];
              return {
                id: docSnap.id,
                title: d.title || 'Untitled Discussion',
                category: d.category || 'General Advice',
                author: d.author || 'Anonymous Student',
                authorId: d.authorId || '',
                timestamp: d.timestamp || 'Recently',
                content: d.content || '',
                upvotes: d.upvotes || 0,
                likedBy,
                userUpvoted: likedBy.includes(loggedInUid),
                comments: d.comments || [],
                targetSchool: d.targetSchool || '',
                createdAt: d.createdAt
              };
            })
            .filter(p => !p.authorId?.startsWith('system-demo') && p.id !== 'disc-1' && p.id !== 'disc-2' && p.id !== 'disc-3');

          loadedPosts.sort((a, b) => {
            const timeA = a.createdAt?.seconds ? a.createdAt.seconds * 1000 : (parseInt(a.id.replace(/\D/g, '')) || 0);
            const timeB = b.createdAt?.seconds ? b.createdAt.seconds * 1000 : (parseInt(b.id.replace(/\D/g, '')) || 0);
            return timeB - timeA;
          });

          setDiscussions(loadedPosts);
          localStorage.setItem(LOCAL_STORAGE_DISCUSSIONS_KEY, JSON.stringify(loadedPosts));
        } else {
          loadStoredDiscussions();
        }
      }, (err) => {
        console.warn('Firestore discussions snapshot warning, falling back to local storage', err);
        loadStoredDiscussions();
      });
    } catch (e) {
      console.warn('Firestore not reachable, using local storage fallback', e);
      loadStoredDiscussions();
    }

    return () => {
      if (unsubscribeFirestore) unsubscribeFirestore();
    };
  }, [loggedInUid]);

  const loadStoredNotifications = () => {
    try {
      const stored = localStorage.getItem(LOCAL_STORAGE_NOTIFS_KEY);
      if (stored) {
        setNotifications(JSON.parse(stored));
      } else {
        setNotifications([]);
      }
    } catch {
      setNotifications([]);
    }
  };

  // Sync Notifications from Firestore (authenticated users only) + LocalStorage fallback
  useEffect(() => {
    if (!authReady || !authUser?.uid) {
      loadStoredNotifications();
      return;
    }

    let unsubscribeNotif: (() => void) | null = null;
    try {
      const q = query(
        collection(db, 'notifications'),
        where('recipientUid', 'in', [authUser.uid, 'all']),
        limit(50)
      );
      unsubscribeNotif = onSnapshot(q, (snapshot) => {
        if (!snapshot.empty) {
          const loaded: DiscussionNotification[] = snapshot.docs
            .map(docSnap => ({ id: docSnap.id, ...docSnap.data() } as DiscussionNotification))
            .filter(n => !n.recipientUid || n.recipientUid === loggedInUid || n.recipientUid === defaultDisplayName || n.recipientUid === 'all');

          loaded.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

          setNotifications(loaded);
          localStorage.setItem(LOCAL_STORAGE_NOTIFS_KEY, JSON.stringify(loaded));
        } else {
          loadStoredNotifications();
        }
      }, () => loadStoredNotifications());
    } catch {
      loadStoredNotifications();
    }
    return () => {
      if (unsubscribeNotif) unsubscribeNotif();
    };
  }, [authReady, authUser?.uid, loggedInUid, defaultDisplayName]);

  const saveNotification = async (notif: DiscussionNotification) => {
    try {
      await addDoc(collection(db, 'notifications'), {
        senderUid: authUser?.uid || '',
        recipientUid: notif.recipientUid,
        senderName: notif.senderName,
        discussionId: notif.discussionId,
        discussionTitle: notif.discussionTitle,
        text: notif.text,
        createdAt: notif.createdAt,
        read: false
      });
    } catch (err) {
      console.warn('Firestore notification add warning', err);
    }

    setNotifications(prev => {
      const updated = [notif, ...prev];
      localStorage.setItem(LOCAL_STORAGE_NOTIFS_KEY, JSON.stringify(updated));
      return updated;
    });

    setToastNotif(notif);
    setTimeout(() => setToastNotif(null), 5000);
  };

  const markNotificationAsRead = async (id: string) => {
    try {
      await updateDoc(doc(db, 'notifications', id), { read: true });
    } catch (e) {
      console.warn('Firestore notification mark read error', e);
    }
    setNotifications(prev => {
      const updated = prev.map(n => n.id === id ? { ...n, read: true } : n);
      localStorage.setItem(LOCAL_STORAGE_NOTIFS_KEY, JSON.stringify(updated));
      return updated;
    });
  };

  const markAllNotificationsAsRead = async () => {
    notifications.forEach(async (n) => {
      if (!n.read) {
        try {
          await updateDoc(doc(db, 'notifications', n.id), { read: true });
        } catch {}
      }
    });
    setNotifications(prev => {
      const updated = prev.map(n => ({ ...n, read: true }));
      localStorage.setItem(LOCAL_STORAGE_NOTIFS_KEY, JSON.stringify(updated));
      return updated;
    });
  };

  const saveAllDiscussionsLocally = (newDiscList: DiscussionPost[]) => {
    try {
      localStorage.setItem(LOCAL_STORAGE_DISCUSSIONS_KEY, JSON.stringify(newDiscList));
    } catch (e) {
      console.warn('LocalStorage quota warning for discussions', e);
    }
  };

  // Trigger @CampusAI Advisor AI Answer in Discussion Thread
  const triggerCampusAiAdvisor = async (postId: string, userQuery: string, discussionTitle: string, userAuthorName: string) => {
    setAiThinkingPostId(postId);
    try {
      const promptText = `A student named "${userAuthorName}" asked in discussion topic "${discussionTitle}":
"${userQuery}"

Provide a direct, intelligent, encouraging, and accurate answer as @CampusAI Advisor, the official Nigerian Higher Education & Admission AI Consultant. Focus on official guidelines (JAMB, CAPS, Post-UTME screening rules, aggregate calculation, subject combinations, cut-off marks, O'Level rules, or study materials). Keep formatting clear with bullet points if helpful. Keep it concise (2 to 4 paragraphs).`;

      const systemInstruction = `You are @CampusAI Advisor, the official resident AI Academic Consultant on CampusAI Nigeria. Provide authoritative, friendly, and concise advice.`;

      const result = await generateContent(promptText, [], systemInstruction);
      const aiText = result.text || "Hello! I am @CampusAI Advisor. How can I assist with your JAMB, Post-UTME preparation or admission strategy?";

      const aiComment: DiscussionComment = {
        id: `c-ai-${Date.now()}`,
        author: '@CampusAI Advisor',
        authorId: 'campusai-bot',
        text: aiText,
        timestamp: 'Just now',
        isAi: true,
        createdAt: new Date().toISOString()
      };

      try {
        const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
        const aiRes = await fetch(getApiUrl(`/api/discussions/${encodeURIComponent(postId)}/ai-comment`), {
          method: 'POST',
          headers,
          body: JSON.stringify({ text: aiText })
        });
        const aiPayload = await aiRes.json().catch(() => ({}));
        if (aiRes.ok && aiPayload?.success && Array.isArray(aiPayload.comments)) {
          setDiscussions(prevDiscussions => {
            const updatedPostList = prevDiscussions.map(p =>
              p.id === postId ? { ...p, comments: aiPayload.comments } : p
            );
            saveAllDiscussionsLocally(updatedPostList);
            return updatedPostList;
          });
        } else {
          setDiscussions(prevDiscussions => {
            const updatedPostList = prevDiscussions.map(p =>
              p.id === postId ? { ...p, comments: [...(p.comments || []), aiComment] } : p
            );
            saveAllDiscussionsLocally(updatedPostList);
            return updatedPostList;
          });
        }
      } catch (e) {
        console.warn('Server AI comment append warning', e);
        setDiscussions(prevDiscussions => {
          const updatedPostList = prevDiscussions.map(p =>
            p.id === postId ? { ...p, comments: [...(p.comments || []), aiComment] } : p
          );
          saveAllDiscussionsLocally(updatedPostList);
          return updatedPostList;
        });
      }

      const aiNotif: DiscussionNotification = {
        id: `notif-ai-${Date.now()}`,
        recipientUid: loggedInUid,
        senderName: '@CampusAI Advisor',
        discussionId: postId,
        discussionTitle: discussionTitle,
        text: `@CampusAI Advisor answered your question in "${discussionTitle.slice(0, 30)}..."`,
        createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        read: false
      };
      saveNotification(aiNotif);
    } catch (err) {
      console.error('Failed to generate @CampusAI Advisor response:', err);
    } finally {
      setAiThinkingPostId(null);
    }
  };

  const handleOpenNewDiscussionModal = () => {
    if (!isUserLoggedIn) {
      if (onLoginRequest) onLoginRequest();
      return;
    }
    setIsNewDiscussionModalOpen(true);
  };

  const handleNewDiscussionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isUserLoggedIn) {
      if (onLoginRequest) onLoginRequest();
      return;
    }

    if (!discTitle.trim() || !discContent.trim()) {
      setDiscError('Please fill in both the discussion title and message content.');
      return;
    }

    const docId = `disc-${Date.now()}`;
    const authorName = discAuthor.trim() || defaultDisplayName || 'Candidate_Member';

    const newPost: DiscussionPost = {
      id: docId,
      title: discTitle.trim(),
      category: discCategory,
      author: authorName,
      authorId: loggedInUid,
      timestamp: 'Just now',
      content: discContent.trim(),
      upvotes: 1,
      likedBy: [loggedInUid],
      userUpvoted: true,
      comments: [],
      targetSchool: discSchool.trim() || undefined
    };

    try {
      await setDoc(doc(db, 'discussions', docId), {
        ...newPost,
        createdAt: serverTimestamp()
      });
    } catch (err) {
      console.warn('Firestore setDoc discussion warning', err);
    }

    const updated = [newPost, ...discussions];
    setDiscussions(updated);
    saveAllDiscussionsLocally(updated);

    const checkAi = (discContent + ' ' + discTitle).toLowerCase();
    const isTaggingAi = checkAi.includes('@campusai') || checkAi.includes('@ai');

    setDiscTitle('');
    setDiscCategory('General Advice');
    setDiscAuthor(defaultDisplayName || '');
    setDiscSchool('');
    setDiscContent('');
    setDiscError('');
    setIsNewDiscussionModalOpen(false);
    setExpandedDiscId(newPost.id);

    if (isTaggingAi) {
      triggerCampusAiAdvisor(docId, newPost.content, newPost.title, authorName);
    }
  };

  const handleToggleUpvote = async (postId: string) => {
    if (!isUserLoggedIn) {
      if (onLoginRequest) onLoginRequest();
      return;
    }

    const post = discussions.find(p => p.id === postId);
    if (!post) return;

    const likedBy = post.likedBy || [];
    const isUpvoted = likedBy.includes(loggedInUid) || post.userUpvoted;
    const newUpvotes = isUpvoted ? Math.max(0, post.upvotes - 1) : post.upvotes + 1;
    const newLikedBy = isUpvoted ? likedBy.filter(id => id !== loggedInUid) : [...likedBy, loggedInUid];

    try {
      await updateDoc(doc(db, 'discussions', postId), {
        upvotes: newUpvotes,
        likedBy: isUpvoted ? arrayRemove(loggedInUid) : arrayUnion(loggedInUid)
      });
    } catch (err) {
      console.warn('Firestore updateDoc upvote warning', err);
    }

    const updated = discussions.map(p => {
      if (p.id === postId) {
        return {
          ...p,
          upvotes: newUpvotes,
          likedBy: newLikedBy,
          userUpvoted: !isUpvoted
        };
      }
      return p;
    });
    setDiscussions(updated);
    saveAllDiscussionsLocally(updated);
  };

  const handleAddComment = async (postId: string) => {
    if (!isUserLoggedIn) {
      if (onLoginRequest) onLoginRequest();
      return;
    }

    if (!replyText.trim()) return;

    const authorName = replyAuthor.trim() || defaultDisplayName || 'Scholar_Guest';
    const commentBody = replyText.trim();
    const newComment: DiscussionComment = {
      id: `comment-${Date.now()}`,
      author: authorName,
      authorId: loggedInUid,
      text: commentBody,
      timestamp: 'Just now',
      createdAt: new Date().toISOString()
    };

    const targetPost = discussions.find(p => p.id === postId);
    if (!targetPost) return;

    const updatedComments = [...(targetPost.comments || []), newComment];

    try {
      await updateDoc(doc(db, 'discussions', postId), {
        comments: updatedComments
      });
    } catch (err) {
      console.warn('Firestore updateDoc comment warning', err);
    }

    const updated = discussions.map(p => {
      if (p.id === postId) {
        return {
          ...p,
          comments: updatedComments
        };
      }
      return p;
    });

    setDiscussions(updated);
    saveAllDiscussionsLocally(updated);
    setReplyText('');

    if (targetPost.authorId && targetPost.authorId !== loggedInUid && targetPost.authorId !== 'campusai-bot') {
      const replyNotif: DiscussionNotification = {
        id: `notif-rep-${Date.now()}`,
        recipientUid: targetPost.authorId,
        senderName: authorName,
        discussionId: targetPost.id,
        discussionTitle: targetPost.title,
        text: `${authorName} replied: "${commentBody.slice(0, 45)}..."`,
        createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        read: false
      };
      saveNotification(replyNotif);
    }

    const checkAi = commentBody.toLowerCase();
    const isTaggingAi = checkAi.includes('@campusai') || checkAi.includes('@ai');

    if (isTaggingAi) {
      triggerCampusAiAdvisor(postId, commentBody, targetPost.title, authorName);
    }
  };

  const onRequestDeleteDiscussion = (post: DiscussionPost) => {
    if (!isUserLoggedIn) {
      if (onLoginRequest) onLoginRequest();
      return;
    }
    setDeleteTarget({
      type: 'discussion',
      id: post.id,
      title: post.title
    });
  };

  const onRequestDeleteComment = (postId: string, comment: DiscussionComment) => {
    if (!isUserLoggedIn) {
      if (onLoginRequest) onLoginRequest();
      return;
    }
    setDeleteTarget({
      type: 'comment',
      id: comment.id,
      discussionId: postId,
      title: `reply by @${comment.author}`
    });
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);

    try {
      if (deleteTarget.type === 'discussion') {
        const postId = deleteTarget.id;
        try {
          await deleteDoc(doc(db, 'discussions', postId));
        } catch (err) {
          console.warn('Firestore deleteDoc discussion warning', err);
        }

        setDiscussions(prevDisc => {
          const updated = prevDisc.filter(d => d.id !== postId);
          saveAllDiscussionsLocally(updated);
          return updated;
        });

        if (expandedDiscId === postId) {
          setExpandedDiscId(null);
        }
      } else if (deleteTarget.type === 'comment' && deleteTarget.discussionId) {
        const postId = deleteTarget.discussionId;
        const commentId = deleteTarget.id;

        const targetPost = discussions.find(d => d.id === postId);
        if (targetPost) {
          let updatedComments = (targetPost.comments || []).filter(c => c.id !== commentId);
          try {
            const headers = await getAuthHeaders();
            const delRes = await fetch(
              getApiUrl(`/api/discussions/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`),
              { method: 'DELETE', headers }
            );
            const delPayload = await delRes.json().catch(() => ({}));
            if (!delRes.ok) {
              console.warn('Server comment delete rejected:', delPayload?.error || delRes.status);
              return;
            }
            if (Array.isArray(delPayload?.comments)) {
              updatedComments = delPayload.comments;
            }
          } catch (err) {
            console.warn('Server comment delete warning', err);
            return;
          }

          setDiscussions(prevDisc => {
            const updated = prevDisc.map(d => d.id === postId ? { ...d, comments: updatedComments } : d);
            saveAllDiscussionsLocally(updated);
            return updated;
          });
        }
      }
    } finally {
      setIsDeleting(false);
      setDeleteTarget(null);
    }
  };

  const discussionCategories = ['All', 'General Advice', 'Subject Combination', 'PDF Requests & Notes', 'Post-UTME Prep', 'CAPS & Clearance'];

  const filteredDiscussions = discussions.filter(disc => {
    const matchesCat = selectedDiscussionCategory === 'All' || disc.category === selectedDiscussionCategory;
    const matchesSearch =
      disc.title.toLowerCase().includes(discussionSearch.toLowerCase()) ||
      disc.content.toLowerCase().includes(discussionSearch.toLowerCase()) ||
      disc.author.toLowerCase().includes(discussionSearch.toLowerCase()) ||
      (disc.targetSchool && disc.targetSchool.toLowerCase().includes(discussionSearch.toLowerCase()));

    return matchesCat && matchesSearch;
  });

  const unreadNotifCount = notifications.filter(n => !n.read).length;

  return (
    <div className={embedded ? "w-full p-2 sm:p-4 text-gray-900 dark:text-gray-100" : "min-h-screen bg-gray-50 dark:bg-gray-950 text-gray-900 dark:text-gray-100 py-8 px-4 sm:px-6 lg:px-8"}>
      {!embedded && (
        <SEO
          title="Student Discussion Hub & Peer Community | CampusAI Nigeria"
          description="Join Nigerian JAMB & Post-UTME candidate group discussions, ask admission questions, get @CampusAI Advisor replies, and collaborate with peers."
          canonical="/discussions"
        />
      )}

      <div className={embedded ? "w-full space-y-6" : "max-w-7xl mx-auto space-y-8"}>
        {/* Header Hero */}
        {!embedded && (
          <div className="bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-700 rounded-3xl p-6 sm:p-10 text-white shadow-xl relative overflow-hidden">
            <div className="absolute top-0 right-0 -mr-16 -mt-16 w-64 h-64 bg-white/10 rounded-full blur-2xl pointer-events-none" />
            <div className="relative z-10 max-w-3xl space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/20 backdrop-blur-md text-xs font-bold tracking-wide uppercase">
                  <Users size={14} />
                  <span>Academic Community & Peer Hub</span>
                </div>

                {activeUser ? (
                  <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-950/40 border border-emerald-300/30 text-emerald-200 text-xs font-bold">
                    <UserCheck size={14} className="text-emerald-400" />
                    <span>Logged in: {defaultDisplayName || activeUser.email}</span>
                  </div>
                ) : (
                  <button
                    onClick={onLoginRequest}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-500/30 hover:bg-amber-500/50 border border-amber-300/30 text-amber-200 text-xs font-bold transition-all cursor-pointer"
                  >
                    <LogIn size={13} />
                    <span>Sign In to Sync Account</span>
                  </button>
                )}
              </div>

              <h1 className="text-3xl sm:text-4xl font-black tracking-tight leading-tight">
                CampusAI Student Discussion Hub
              </h1>
              <p className="text-sm sm:text-base text-emerald-100 font-medium leading-relaxed">
                Join the candidate discussion group to ask questions, share admission advice, tag @CampusAI Advisor for instant guidance, and collaborate with scholars across Nigeria.
              </p>

              <div className="pt-2 flex flex-wrap items-center gap-3">
                <button
                  onClick={handleOpenNewDiscussionModal}
                  className="px-5 py-2.5 rounded-2xl bg-white text-emerald-800 font-extrabold text-xs hover:bg-emerald-50 transition-all shadow-lg flex items-center gap-2 cursor-pointer"
                >
                  <MessageCirclePlus size={16} />
                  <span>Start Group Discussion</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Top Bar Controls & Notifications */}
        <div className="flex items-center justify-between gap-2 border-b border-gray-200 dark:border-gray-800 pb-3">
          <div className="px-4 py-2 rounded-xl font-black text-xs sm:text-sm flex items-center gap-2 bg-emerald-600 text-white shadow-sm">
            <Users size={16} />
            <span>Discussion Hub & Community ({discussions.length})</span>
          </div>

          <button
            onClick={() => setIsNotifOpen(true)}
            className="relative ml-auto px-4 py-2 rounded-xl font-bold text-xs sm:text-sm flex items-center gap-2 transition-all cursor-pointer bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 border border-gray-200 dark:border-gray-800 shadow-sm shrink-0"
            title="Discussion Activity Notifications"
          >
            <Bell size={16} className={unreadNotifCount > 0 ? "text-amber-500 animate-bounce" : "text-gray-500"} />
            <span className="hidden sm:inline">Notifications</span>
            {unreadNotifCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500 text-white font-black text-[10px]">
                {unreadNotifCount}
              </span>
            )}
          </button>
        </div>

        {/* Discussion Search & Topic Filter */}
        <div className="space-y-6">
          <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4">
            <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4">
              <div className="relative flex-1">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
                <input
                  type="text"
                  placeholder="Search discussion topics, questions, or school advice..."
                  value={discussionSearch}
                  onChange={(e) => setDiscussionSearch(e.target.value)}
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800/80 text-sm outline-none focus:border-emerald-500 transition-colors"
                />
                {discussionSearch && (
                  <button
                    onClick={() => setDiscussionSearch('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>

              <button
                onClick={handleOpenNewDiscussionModal}
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer shadow-sm"
              >
                <PlusCircle size={16} />
                <span>Ask Question / Suggest Topic</span>
              </button>
            </div>

            <div className="flex items-center gap-2 overflow-x-auto pb-1 pt-2 no-scrollbar">
              <span className="text-xs font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1 shrink-0 mr-1">
                <Filter size={12} /> Topics:
              </span>
              {discussionCategories.map((cat) => (
                <button
                  key={cat}
                  onClick={() => setSelectedDiscussionCategory(cat)}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
                    selectedDiscussionCategory === cat
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {/* Discussions List */}
          <div className="space-y-4">
            {filteredDiscussions.length === 0 ? (
              <div className="bg-white dark:bg-gray-900 border border-dashed border-gray-300 dark:border-gray-800 rounded-3xl p-12 text-center space-y-4">
                <div className="w-16 h-16 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto">
                  <MessageSquare size={32} />
                </div>
                <div className="max-w-md mx-auto space-y-1">
                  <h3 className="font-bold text-base text-gray-900 dark:text-white">No discussions found</h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    Be the first candidate to start a discussion thread or ask for Post-UTME advice!
                  </p>
                </div>
                <button
                  onClick={handleOpenNewDiscussionModal}
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 transition-all inline-flex items-center gap-2 cursor-pointer"
                >
                  <PlusCircle size={14} />
                  <span>Start First Group Discussion</span>
                </button>
              </div>
            ) : (
              filteredDiscussions.map((post) => {
                const isExpanded = expandedDiscId === post.id;
                const isLikedByMe = (post.likedBy || []).includes(loggedInUid) || post.userUpvoted;

                return (
                  <motion.div
                    key={post.id}
                    layout
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl p-5 shadow-sm space-y-4 transition-all"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] font-black uppercase tracking-wider border border-emerald-500/20">
                          {post.category}
                        </span>
                        {post.targetSchool && (
                          <span className="px-2.5 py-1 rounded-lg bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 text-[10px] font-bold">
                            {post.targetSchool}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 text-[11px] text-gray-400">
                        <span className="font-bold text-gray-700 dark:text-gray-300">@{post.author}</span>
                        <span>•</span>
                        <span>{post.timestamp}</span>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onRequestDeleteDiscussion(post);
                          }}
                          title="Remove discussion post"
                          className="p-1 rounded text-red-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors ml-1 cursor-pointer"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <h3
                        onClick={() => setExpandedDiscId(isExpanded ? null : post.id)}
                        className="font-black text-base text-gray-900 dark:text-white hover:text-emerald-600 dark:hover:text-emerald-400 cursor-pointer transition-colors leading-snug"
                      >
                        {post.title}
                      </h3>
                      <p className="text-xs text-gray-600 dark:text-gray-300 leading-relaxed">
                        {post.content}
                      </p>
                    </div>

                    <div className="pt-3 border-t border-gray-100 dark:border-gray-800 flex items-center justify-between gap-4 text-xs font-bold">
                      <div className="flex items-center gap-3">
                        <button
                          onClick={() => handleToggleUpvote(post.id)}
                          className={`px-3 py-1.5 rounded-xl flex items-center gap-1.5 transition-all cursor-pointer ${
                            isLikedByMe
                              ? 'bg-emerald-600 text-white shadow-sm'
                              : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'
                          }`}
                        >
                          {isUserLoggedIn ? <ThumbsUp size={14} /> : <Lock size={13} className="text-amber-500" />}
                          <span>{post.upvotes} Helpful</span>
                        </button>

                        <button
                          onClick={() => setExpandedDiscId(isExpanded ? null : post.id)}
                          className="px-3 py-1.5 rounded-xl bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <MessageCircle size={14} />
                          <span>{(post.comments || []).length} Replies</span>
                        </button>
                      </div>

                      <button
                        onClick={() => setExpandedDiscId(isExpanded ? null : post.id)}
                        className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                      >
                        {isExpanded ? 'Hide Replies' : 'View Thread'}
                      </button>
                    </div>

                    <AnimatePresence>
                      {isExpanded && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: 'auto' }}
                          exit={{ opacity: 0, height: 0 }}
                          className="pt-4 border-t border-gray-100 dark:border-gray-800 space-y-4"
                        >
                          <div className="space-y-3">
                            <h4 className="text-xs font-extrabold uppercase tracking-wider text-gray-400">
                              Member Replies ({(post.comments || []).length})
                            </h4>

                            {(post.comments || []).length === 0 && aiThinkingPostId !== post.id ? (
                              <p className="text-xs text-gray-400 italic">No replies yet. Be the first to share your advice or ask @CampusAI Advisor!</p>
                            ) : (
                              post.comments.map((comment) => {
                                const isAiBot = comment.isAi || comment.author.includes('@CampusAI') || comment.authorId === 'campusai-bot';

                                if (isAiBot) {
                                  return (
                                    <div
                                      key={comment.id}
                                      className="p-4 rounded-xl bg-gradient-to-r from-emerald-500/10 via-teal-500/10 to-cyan-500/10 border border-emerald-500/30 space-y-2 text-xs shadow-sm"
                                    >
                                      <div className="flex items-center justify-between text-[11px]">
                                        <div className="flex items-center gap-1.5 font-extrabold text-emerald-700 dark:text-emerald-300">
                                          <div className="p-1 rounded-lg bg-emerald-600 text-white">
                                            <Bot size={14} />
                                          </div>
                                          <span>@CampusAI Advisor</span>
                                          <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white font-black text-[9px] uppercase tracking-wider">
                                            Official AI
                                          </span>
                                        </div>
                                        <span className="text-gray-400">{comment.timestamp}</span>
                                      </div>
                                      <div className="text-gray-800 dark:text-gray-100 font-medium leading-relaxed whitespace-pre-line pl-1">
                                        {comment.text}
                                      </div>
                                    </div>
                                  );
                                }

                                return (
                                  <div
                                    key={comment.id}
                                    className="p-3.5 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-100 dark:border-gray-800 space-y-1 text-xs"
                                  >
                                    <div className="flex items-center justify-between text-[11px]">
                                      <span className="font-extrabold text-emerald-600 dark:text-emerald-400">
                                        @{comment.author}
                                      </span>
                                      <div className="flex items-center gap-2">
                                        <span className="text-gray-400">{comment.timestamp}</span>
                                        <button
                                          onClick={() => onRequestDeleteComment(post.id, comment)}
                                          title="Delete reply"
                                          className="p-1 rounded text-red-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                                        >
                                          <Trash2 size={12} />
                                        </button>
                                      </div>
                                    </div>
                                    <p className="text-gray-700 dark:text-gray-200 font-medium leading-relaxed">
                                      {comment.text}
                                    </p>
                                  </div>
                                );
                              })
                            )}

                            {aiThinkingPostId === post.id && (
                              <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-3 text-xs text-emerald-700 dark:text-emerald-300 animate-pulse font-bold">
                                <Sparkles size={18} className="text-emerald-600 dark:text-emerald-400 animate-spin" />
                                <span>@CampusAI Advisor is analyzing your question and drafting an answer...</span>
                              </div>
                            )}
                          </div>

                          {!isUserLoggedIn ? (
                            <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 text-center space-y-2.5">
                              <div className="inline-flex items-center justify-center p-2 rounded-full bg-emerald-100 dark:bg-emerald-900/60 text-emerald-600 dark:text-emerald-300">
                                <Lock size={16} />
                              </div>
                              <div className="space-y-1">
                                <p className="text-xs font-black text-gray-900 dark:text-white">
                                  Log in required to reply or like discussions
                                </p>
                                <p className="text-[11px] text-gray-500 dark:text-gray-400 max-w-sm mx-auto">
                                  Guests can view group discussions. To join the conversation, reply, or upvote topics, please sign in.
                                </p>
                              </div>
                              <button
                                onClick={onLoginRequest}
                                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs inline-flex items-center gap-2 shadow-sm transition-all cursor-pointer"
                              >
                                <LogIn size={14} />
                                <span>Sign In to Reply</span>
                              </button>
                            </div>
                          ) : (
                            <div className="space-y-2 pt-2">
                              <div className="flex items-center justify-between gap-2 pb-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!replyText.toLowerCase().includes('@campusai')) {
                                      setReplyText(prev => prev ? `${prev} @campusai ` : '@campusai ');
                                    }
                                  }}
                                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-100 dark:bg-emerald-900/60 hover:bg-emerald-200 dark:hover:bg-emerald-900 text-emerald-800 dark:text-emerald-200 text-[11px] font-bold cursor-pointer transition-all border border-emerald-300/50"
                                  title="Tag @CampusAI Advisor for instant AI response"
                                >
                                  <Bot size={13} className="text-emerald-600 dark:text-emerald-400" />
                                  <span>Mention @CampusAI for instant answer</span>
                                </button>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <input
                                  type="text"
                                  placeholder="Your Display Name"
                                  value={replyAuthor}
                                  onChange={(e) => setReplyAuthor(e.target.value)}
                                  className="px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800 text-xs font-bold outline-none focus:border-emerald-500"
                                />
                              </div>

                              <div className="flex items-center gap-2">
                                <input
                                  type="text"
                                  placeholder="Write a reply or tag @campusai..."
                                  value={replyText}
                                  onChange={(e) => setReplyText(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleAddComment(post.id);
                                  }}
                                  className="flex-1 px-3.5 py-2 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800 text-xs outline-none focus:border-emerald-500 font-medium"
                                />
                                <button
                                  onClick={() => handleAddComment(post.id)}
                                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center gap-1.5 transition-all shadow-sm cursor-pointer shrink-0"
                                >
                                  <Send size={14} />
                                  <span>Reply</span>
                                </button>
                              </div>
                            </div>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </motion.div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* New Discussion Modal */}
      <AnimatePresence>
        {isNewDiscussionModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-3xl p-6 w-full max-w-lg shadow-2xl space-y-5"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                    <MessageCirclePlus size={20} />
                  </div>
                  <h3 className="font-black text-lg text-gray-900 dark:text-white">Start New Discussion</h3>
                </div>
                <button
                  onClick={() => setIsNewDiscussionModalOpen(false)}
                  className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>

              <form onSubmit={handleNewDiscussionSubmit} className="space-y-4 text-xs font-medium">
                {discError && (
                  <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-red-600 dark:text-red-300 flex items-center gap-2 text-xs">
                    <AlertCircle size={14} />
                    <span>{discError}</span>
                  </div>
                )}

                <div>
                  <label className="block text-gray-700 dark:text-gray-300 font-bold mb-1">
                    Discussion Title / Question *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. What is the cut-off mark for UNILAG Law this year?"
                    value={discTitle}
                    onChange={(e) => setDiscTitle(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800 outline-none focus:border-emerald-500 text-xs font-bold"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-gray-700 dark:text-gray-300 font-bold mb-1">
                      Topic Category
                    </label>
                    <select
                      value={discCategory}
                      onChange={(e) => setDiscCategory(e.target.value as DiscussionPost['category'])}
                      className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800 outline-none focus:border-emerald-500 text-xs font-bold"
                    >
                      <option value="General Advice">General Advice</option>
                      <option value="Subject Combination">Subject Combination</option>
                      <option value="PDF Requests & Notes">PDF Requests & Notes</option>
                      <option value="Post-UTME Prep">Post-UTME Prep</option>
                      <option value="CAPS & Clearance">CAPS & Clearance</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-gray-700 dark:text-gray-300 font-bold mb-1">
                      Target Institution (Optional)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. UNILAG, OAU, UI"
                      value={discSchool}
                      onChange={(e) => setDiscSchool(e.target.value)}
                      className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800 outline-none focus:border-emerald-500 text-xs font-bold"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-gray-700 dark:text-gray-300 font-bold mb-1">
                    Display Name
                  </label>
                  <input
                    type="text"
                    placeholder="Your Display Name"
                    value={discAuthor}
                    onChange={(e) => setDiscAuthor(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800 outline-none focus:border-emerald-500 text-xs font-bold"
                  />
                </div>

                <div>
                  <label className="block text-gray-700 dark:text-gray-300 font-bold mb-1">
                    Discussion Details / Message *
                  </label>
                  <textarea
                    rows={4}
                    required
                    placeholder="Write details about your question, advice, or study request..."
                    value={discContent}
                    onChange={(e) => setDiscContent(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800 outline-none focus:border-emerald-500 text-xs font-medium"
                  />
                </div>

                <div className="pt-2 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setIsNewDiscussionModalOpen(false)}
                    className="px-4 py-2 rounded-xl bg-gray-100 dark:bg-gray-800 font-bold text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-2 transition-all shadow-sm cursor-pointer"
                  >
                    <Send size={14} />
                    <span>Publish Topic</span>
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Notifications Modal */}
      <AnimatePresence>
        {isNotifOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-3xl p-6 w-full max-w-lg shadow-2xl space-y-4 max-h-[85vh] flex flex-col"
            >
              <div className="flex items-center justify-between border-b border-gray-100 dark:border-gray-800 pb-3">
                <div className="flex items-center gap-2">
                  <div className="p-2 rounded-xl bg-amber-500/10 text-amber-500">
                    <Bell size={20} />
                  </div>
                  <div>
                    <h3 className="font-black text-base text-gray-900 dark:text-white">Discussion Activity Notifications</h3>
                    <p className="text-[11px] text-gray-500">Replies & @CampusAI Advisor responses</p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {unreadNotifCount > 0 && (
                    <button
                      onClick={markAllNotificationsAsRead}
                      className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <CheckCheck size={14} />
                      <span>Mark all read</span>
                    </button>
                  )}
                  <button
                    onClick={() => setIsNotifOpen(false)}
                    className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 cursor-pointer"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
                {notifications.length === 0 ? (
                  <div className="p-8 text-center space-y-2 text-gray-400">
                    <Bell className="mx-auto text-gray-300 dark:text-gray-700" size={32} />
                    <p className="text-xs font-bold">No notifications yet</p>
                    <p className="text-[11px]">You will be notified when members reply to your group discussions or when @CampusAI Advisor responds.</p>
                  </div>
                ) : (
                  notifications.map((notif) => (
                    <div
                      key={notif.id}
                      onClick={() => {
                        markNotificationAsRead(notif.id);
                        if (notif.discussionId) {
                          setExpandedDiscId(notif.discussionId);
                          setIsNotifOpen(false);
                        }
                      }}
                      className={`p-3.5 rounded-2xl border transition-all cursor-pointer text-xs space-y-1 ${
                        notif.read
                          ? 'bg-gray-50 dark:bg-gray-800/40 border-gray-100 dark:border-gray-800 opacity-80'
                          : 'bg-emerald-50/80 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 shadow-sm'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-extrabold text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
                          {notif.senderName.includes('CampusAI') && <Bot size={13} className="text-emerald-600" />}
                          <span>{notif.senderName}</span>
                        </span>
                        <span className="text-gray-400">{notif.createdAt}</span>
                      </div>
                      <p className="text-gray-800 dark:text-gray-200 font-medium leading-snug">
                        {notif.text}
                      </p>
                      <div className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold">
                        Topic: "{notif.discussionTitle}"
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="pt-2 border-t border-gray-100 dark:border-gray-800 text-center">
                <button
                  onClick={() => setIsNotifOpen(false)}
                  className="px-5 py-2 rounded-xl bg-gray-100 dark:bg-gray-800 font-bold text-xs text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors cursor-pointer w-full"
                >
                  Close Notifications
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Toast Banner */}
      <AnimatePresence>
        {toastNotif && (
          <motion.div
            initial={{ opacity: 0, y: 50, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 50, scale: 0.9 }}
            className="fixed bottom-6 right-6 z-50 max-w-sm w-full bg-gray-900 text-white rounded-2xl p-4 shadow-2xl border border-emerald-500/40 flex items-start gap-3"
          >
            <div className="p-2 rounded-xl bg-emerald-500/20 text-emerald-400 shrink-0 mt-0.5">
              {toastNotif.senderName.includes('CampusAI') ? <Bot size={20} /> : <Bell size={20} />}
            </div>
            <div className="flex-1 space-y-1 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-black text-emerald-400">{toastNotif.senderName}</span>
                <span className="text-[10px] text-gray-400">{toastNotif.createdAt}</span>
              </div>
              <p className="text-gray-200 font-medium leading-snug line-clamp-2">
                {toastNotif.text}
              </p>
              <button
                onClick={() => {
                  setExpandedDiscId(toastNotif.discussionId);
                  setToastNotif(null);
                }}
                className="text-[11px] font-bold text-emerald-300 hover:underline inline-block pt-1 cursor-pointer"
              >
                View Discussion Thread
              </button>
            </div>
            <button
              onClick={() => setToastNotif(null)}
              className="text-gray-400 hover:text-white p-1 cursor-pointer"
            >
              <X size={14} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation Modal */}
      <AnimatePresence>
        {deleteTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-3xl p-6 w-full max-w-md shadow-2xl space-y-4"
            >
              <div className="flex items-center gap-3">
                <div className="p-3 rounded-2xl bg-red-500/10 text-red-500 shrink-0">
                  <AlertCircle size={24} />
                </div>
                <div>
                  <h3 className="font-black text-base text-gray-900 dark:text-white">
                    Confirm Deletion
                  </h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {deleteTarget.type === 'discussion' ? 'Remove Discussion Topic' : 'Delete Reply'}
                  </p>
                </div>
              </div>

              <p className="text-xs text-gray-700 dark:text-gray-300 font-medium leading-relaxed bg-gray-50 dark:bg-gray-800/50 p-3.5 rounded-xl border border-gray-100 dark:border-gray-800">
                Are you sure you want to permanently delete <strong className="text-gray-900 dark:text-white">"{deleteTarget.title}"</strong>? This item will be removed from the discussion hub.
              </p>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  onClick={() => setDeleteTarget(null)}
                  disabled={isDeleting}
                  className="px-4 py-2.5 rounded-xl bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 text-xs font-bold transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={handleConfirmDelete}
                  disabled={isDeleting}
                  className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold flex items-center gap-2 transition-all cursor-pointer shadow-sm disabled:opacity-50"
                >
                  {isDeleting ? <RefreshCw size={14} className="animate-spin" /> : <Trash2 size={14} />}
                  <span>{isDeleting ? 'Deleting...' : 'Yes, Delete'}</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default DiscussionHub;
