interface Card {
  readonly message: string;
  answer: "accept" | "refuse" | null;
}

interface Question {
  readonly message: string;
  answer: "yes" | "no" | null;
}

const YES = /^[^\p{L}\p{N}]*(yes|yep|yeah|y|ok|okay|sure|approved?|confirm(ed)?|s[ií]|dale|apruebo|confirmo|aprobado|sim|oui|ja)(?![\p{L}\p{N}])/iu;
const wordsOf = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export class Approvals {
  private readonly cards = new Map<string, Set<Card>>();
  private readonly questions = new Map<string, Map<string, Question>>();

  showCard(threadId: string, message: string) {
    const card: Card = { message, answer: null };
    const cards = this.cards.get(threadId) ?? new Set<Card>();
    this.cards.set(threadId, cards.add(card));
    return {
      answer: () => card.answer,
      close: () => {
        cards.delete(card);
        if (!cards.size && this.cards.get(threadId) === cards) this.cards.delete(threadId);
      },
    };
  }

  answerCard(threadId: string, message: string, accepted: boolean) {
    const card = [...(this.cards.get(threadId) ?? [])].find((shown) => shown.answer === null && shown.message === message);
    if (card) card.answer = accepted ? "accept" : "refuse";
  }

  askInChat(threadId: string, key: string, message: string) {
    const questions = this.questions.get(threadId) ?? new Map<string, Question>();
    this.questions.set(threadId, questions.set(key, { message, answer: null }));
  }

  takeChatAnswer(threadId: string, key: string) {
    const questions = this.questions.get(threadId);
    const answer = questions?.get(key)?.answer ?? null;
    if (answer) questions!.delete(key);
    return answer;
  }

  personWrote(threadId: string, shown: string, reply: string) {
    const questions = this.questions.get(threadId);
    if (!questions) return;
    const seen = wordsOf(shown);
    for (const [key, question] of questions)
      if (question.answer) questions.delete(key);
      else if (seen.includes(wordsOf(question.message))) question.answer = YES.test(reply) ? "yes" : "no";
  }

  waits(threadId: string) {
    return this.cards.has(threadId) || Boolean(this.questions.get(threadId)?.size);
  }

  forget(threadId: string) {
    this.questions.delete(threadId);
  }
}
