# Manual de utilização do CRM imobiliário

Este manual explica as rotinas de cadastro de clientes e imóveis, registro de vendas e contratos de aluguel e consulta do fluxo de caixa.

## Antes de começar

- Entre com o usuário e a senha fornecidos pelo administrador da imobiliária.
- Os menus e as ações disponíveis dependem do perfil: **Administrador**, **Financeiro** ou **Corretor**.
- O corretor trabalha com os clientes atribuídos à sua carteira. O administrador consulta e administra toda a equipe. O perfil Financeiro acessa as rotinas financeiras, mas não a administração de usuários nem a auditoria.
- Para registrar uma venda ou um contrato de aluguel, o corretor responsável precisa ter uma regra de comissão ativa para aquele tipo de negócio. O administrador ou Financeiro pode conferir e configurar as regras em **Financeiro → Configurações**.
- Cadastre primeiro os clientes e o imóvel envolvidos. Eles serão selecionados nos formulários financeiros.

## 1. Cadastrar um cliente

1. No menu principal, abra **Clientes** e selecione **Cadastrar cliente**.
2. Informe o **nome completo**. CPF/CNPJ, telefone, WhatsApp, e-mail e renda ajudam a identificar e atender o cliente. CPF/CNPJ duplicado não pode ser cadastrado novamente.
3. Informe o **CEP**. Quando os oito números forem reconhecidos, o sistema consulta o endereço e pode preencher a rua, o bairro e a cidade. Confira o resultado e acrescente número ou complemento no campo **Endereço**. Se a consulta falhar, preencha o endereço manualmente.
4. Marque um ou mais **Papéis do cliente**:
   - **Comprador** para quem pode ser selecionado em uma venda;
   - **Locatário** para quem pode ser selecionado como inquilino;
   - **Proprietário** para quem pode ser selecionado como dono do imóvel ou receber repasse;
   - **Investidor** quando esse perfil também for relevante.
5. Se houver autorização registrada, marque o consentimento e indique como ele foi obtido.
6. Em **Perfil de interesse**, informe tipo, finalidade, faixa de preço, quartos mínimos e bairros. Essa parte é opcional e permite sugerir imóveis compatíveis na ficha do cliente e na Visão Geral dos corretores.
7. Acrescente observações necessárias e selecione **Cadastrar cliente**.

O cadastro aparece na lista de clientes. Abra o registro para consultar dados, atividades e imóveis compatíveis. O administrador pode definir o corretor responsável; no cadastro feito pelo corretor, a atribuição fica com a própria conta.

## 2. Cadastrar um imóvel

1. Abra **Imóveis** e selecione **Cadastrar imóvel**.
2. Em **Identificação**, informe o título, o tipo, a finalidade e o status. O código do imóvel é criado automaticamente ao salvar.
3. Selecione o proprietário cadastrado, se conhecido. O administrador também pode definir o corretor responsável.
4. Preencha o endereço. A consulta do CEP pode completar os dados; revise tudo antes de salvar.
5. Informe valores de venda e/ou aluguel, condomínio, IPTU, áreas, quartos, suítes, banheiros e vagas conforme disponíveis.
6. Acrescente a descrição e selecione **Cadastrar imóvel**.
7. Depois que o imóvel for salvo, inclua as fotos e documentos. É possível enviar até oito fotos JPG, PNG ou WebP; a primeira enviada vira a capa. Depois, use as opções para reordenar, escolher outra capa ou excluir uma foto. Documentos podem ser PDF, Word, Excel, texto ou imagem, com até 50 MB cada.

O status **Disponível** indica que o imóvel pode aparecer na vitrine. Para um novo contrato de aluguel, o sistema também aceita imóvel com status **Reservado**, desde que a finalidade seja **Aluguel** ou **Venda e aluguel**. Imóveis vendidos, alugados ou inativos não ficam disponíveis para novas operações.

Na lista **Imóveis**, use busca e filtros por código/título/cidade, tipo, status, finalidade, bairro, quartos e preço. Corretores podem consultar os imóveis da equipe; a edição e exclusão respeitam as permissões do cadastro.

## 3. Registrar uma venda

### Preparação

1. Confira se o imóvel está cadastrado e se o cliente comprador tem o papel **Comprador**.
2. Em **Financeiro → Configurações**, confirme se o corretor possui uma regra ativa para **Venda**. A regra pode ser percentual sobre o valor da venda ou um valor fixo.

### Cadastro

1. Abra **Financeiro → Vendas e comissões** e selecione **Registrar venda**. O registro da venda é feito pelo Administrador ou Financeiro.
2. Selecione o imóvel, o comprador e o corretor responsável.
3. Informe o **Valor total**, o **Sinal** (use zero se não houver), a **Data do contrato** e, se houver sinal, o vencimento dele.
4. Se o sinal não cobrir o valor total, informe a quantidade de parcelas restantes e o vencimento da primeira. O sistema distribui o saldo entre as parcelas e calcula os vencimentos mensais.
5. Acrescente observações, se necessário, e selecione **Registrar venda e gerar parcelas**.

O sistema cria os lançamentos do sinal e das parcelas, além da comissão prevista. A comissão fica disponível para pagamento proporcionalmente aos recebimentos confirmados.

### Registrar recebimentos

1. Localize a venda e a parcela ou sinal que foi recebido.
2. Selecione **Baixar**.
3. Informe a data e a hora e escolha a forma de pagamento.
4. Revise e confirme o pagamento integral.

O módulo registra baixa integral; não há baixa parcial. Se houver atraso, multa e juros seguem as configurações financeiras que estavam gravadas no lançamento. A comissão vinculada ao recebimento passa para **A pagar**. Para pagar, use **Pagar comissão**, informe data e forma de pagamento e confirme.

## 4. Criar um contrato de aluguel

### Preparação

1. Confirme que o imóvel tem finalidade **Aluguel** ou **Venda e aluguel** e está **Disponível** ou **Reservado**.
2. Confira se os clientes têm os papéis **Locatário** e **Proprietário**. O locatário e o proprietário devem ser pessoas diferentes.
3. Em **Financeiro → Configurações**, confirme uma regra ativa de comissão de **Aluguel** para o corretor responsável. A regra pode ser percentual sobre aluguel mensal/anual ou valor fixo.

### Cadastro

1. Abra **Financeiro → Aluguéis e repasses** e selecione **Novo contrato**. Essa rotina fica disponível para Administrador e Financeiro.
2. Selecione imóvel, locatário, proprietário e corretor.
3. Informe aluguel mensal, dia de vencimento (de 1 a 31), início do contrato e, se houver, fim.
4. Confira a taxa de administração. Ela é descontada no cálculo do repasse ao proprietário.
5. Mantenha **Aplicar reajuste anual** marcado se o contrato tiver reajuste. Nesse caso, informe o índice de referência e o percentual anual acordado. O CRM aplica o percentual definido; não consulta índices externos.
6. Selecione **Criar contrato e gerar cobranças**.

O sistema gera as cobranças mensais para os próximos 12 meses e a comissão prevista. Quando necessário, use **Gerar 12 meses** no contrato para criar mais cobranças futuras. Períodos parciais no começo ou no fim do contrato são calculados proporcionalmente aos dias.

### Receber aluguel e repassar ao proprietário

1. Na cobrança correta, selecione **Registrar recebimento integral**.
2. Informe data e hora, forma de pagamento e confirme.
3. Após a baixa do aluguel, confira o repasse correspondente. O valor líquido é calculado assim:

   **Aluguel recebido − taxa de administração − descontos/despesas = valor líquido do repasse**

4. Antes de baixar o repasse, lance eventuais descontos ou despesas e, se necessário, agende a data do repasse.
5. Selecione **Baixar repasse**, informe os dados do pagamento e confirme.
6. Depois da baixa, use **Gerar recibo** para abrir a impressão do comprovante. Se desejar, anexe também o comprovante recebido.

O sistema cria o repasse depois do recebimento do aluguel. A comissão de locação fica disponível para pagamento após o primeiro recebimento integral.

## 5. Consultar e operar o fluxo de caixa

O fluxo de caixa consolidado é acessível aos perfis **Administrador** e **Financeiro**. Ele reúne lançamentos originados de vendas, aluguéis, comissões, repasses e despesas; não é necessário duplicar esses lançamentos diretamente nessa tela.

### Registrar uma despesa para aparecer no fluxo

1. Abra **Financeiro → Despesas**.
2. Informe descrição, valor, vencimento e categoria. Centro de custo é opcional.
3. Para uma despesa que se repete, escolha recorrência semanal, mensal ou anual, informe o intervalo e, se quiser, a data final.
4. Selecione **Cadastrar despesa**. As ocorrências ficam previstas, sem serem pagas automaticamente.
5. Quando pagar, use **Registrar pagamento** na despesa. O botão registra a baixa com a data atual e forma Pix. Despesas avulsas em aberto podem ser editadas ou canceladas; recorrências podem ser ampliadas ou pausadas.

### Conferir saldos e lançamentos

1. Abra **Fluxo de Caixa** pela Visão Geral ou por uma tela do Financeiro.
2. Defina as datas **De** e **Até**.
3. Se necessário, filtre por movimento (entrada/saída), status, imóvel, corretor, cliente ou categoria.
4. Confira os indicadores:
   - **Saldo realizado no período**: entradas pagas menos saídas pagas no intervalo;
   - **A receber** e **A pagar**: valores previstos ainda em aberto no intervalo;
   - **Inadimplência**: valores em atraso;
   - **Saldo acumulado**: saldo até a data final selecionada.
5. Consulte o gráfico para comparar os meses realizados e a projeção dos próximos meses. Na lista, escolha agrupamento diário, mensal ou anual.
6. Use **Baixar CSV filtrado** para planilha ou **Salvar relatório em PDF** para imprimir/salvar uma cópia.

Se um lançamento esperado não aparecer, revise o intervalo de datas e os filtros. Confira também se a venda, cobrança, despesa ou pagamento foi efetivamente registrado na tela de origem.

## Dúvidas comuns

| Situação | O que conferir |
| --- | --- |
| O comprador não aparece na venda | Abra o cadastro do cliente e confirme o papel **Comprador**. |
| Locatário ou proprietário não aparece | Confirme o papel correspondente no cadastro do cliente. |
| O imóvel não aparece em novo contrato | Confira finalidade e status do imóvel; para aluguel, ele precisa ser **Aluguel** ou **Venda e aluguel** e estar **Disponível** ou **Reservado**. |
| Não consigo escolher o corretor em uma venda ou locação | Peça ao Administrador/Financeiro para conferir se existe uma regra de comissão ativa para aquele corretor e tipo de negócio. |
| O CEP não preencheu o endereço | Verifique os oito números. Se a consulta não encontrar ou estiver indisponível, preencha o endereço manualmente. |
| O valor do fluxo não bate com o previsto | Confira os filtros e datas, depois verifique se as baixas foram confirmadas. Lançamentos em aberto são previstos, não realizados. |
| Apareceu mensagem de sessão expirada | Entre novamente no CRM e repita a ação. Antes de reenviar um cadastro, confira a lista para evitar duplicidade. |

## Permissões e cuidado com dados

Cada pessoa deve usar sua própria conta. O corretor consulta os clientes da própria carteira e somente as rotinas financeiras permitidas ao perfil; Administrador e Financeiro têm acesso ao fluxo e às operações financeiras. O administrador é o único perfil com acesso à auditoria e à administração de usuários. Evite registrar dados pessoais desnecessários nas observações e não compartilhe senhas pelo próprio CRM.
