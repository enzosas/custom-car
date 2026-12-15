import { TabButton } from './TabButton';
import { useRef } from 'react';
import type { ModoPainel } from './tipos';
import { useRolarAte, useSinal } from '../../hooks/useSinal';

interface Props {
    /** objeto do GAME_CONFIG onde a escolha é gravada, em `chave` (o índice da opção) */
    objeto: Record<string, number>;
    chave: string;
    opcoes: string[];
    modo: ModoPainel;
    onAlterado: () => void;
    /** cursor do teclado nesta linha; `acionar` muda a cada L (passa para a próxima opção) */
    cursor?: boolean;
    acionar?: number;
}

/** Linha de botões lado a lado (como o seletor de estilo): o escolhido fica afundado. */
export function SeletorOpcoes({ objeto, chave, opcoes, modo, onAlterado, cursor = false, acionar = 0 }: Props) {
    const ref = useRef<HTMLDivElement>(null);
    useRolarAte(ref, cursor);
    const atual = Math.round(objeto[chave] ?? 0);
    const escolher = (i: number) => {
        if (atual === i) return;
        objeto[chave] = i;
        onAlterado();
    };
    useSinal(acionar, cursor, () => escolher((atual + 1) % opcoes.length));
    return (
        <div ref={ref} className={`painel-seletor painel-seletor-varios ${modo}${cursor ? ' nav-cursor' : ''}`} role="group" aria-label={chave}>
            {opcoes.map((o, i) => <TabButton key={o} texto={o} ativo={i === atual} modo={modo} onClick={() => escolher(i)} />)}
        </div>
    );
}
