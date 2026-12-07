# Módulo financeiro — Fases 1 a 4

O módulo contém as telas de vendas e comissões, aluguéis e repasses, despesas, configurações e fluxo de caixa. As migrações 008–017 foram confirmadas como executadas no Supabase; a 018 está preparada localmente e ainda precisa ser aplicada.

## Dependências e aplicação

1. Confirme que o projeto Supabase já tem o esquema base (`001_initial_schema.sql`) e a migração de ciclo de vida de usuários (`006_admin_user_lifecycle.sql`), pois esta etapa usa a auditoria e a verificação de usuários ativos existentes. As demais migrações já aplicadas podem permanecer como estão.
2. As migrações `008` a `017` já foram executadas no Supabase. Não as execute novamente. A `018_finance_rental_retention_policy.sql` contém as regras novas de locação descritas ao final deste documento.
3. A migração cria o papel `financeiro`, tabelas financeiras, regras RLS, auditoria por campo e o bucket privado `finance-files`.
4. Em **Usuários**, o admin poderá criar ou alterar o perfil para **Financeiro**. O usuário deve sair e entrar novamente para receber as permissões atualizadas.

Não execute o arquivo `001_initial_schema.sql` em uma base que já contém o CRM: ele é destinado a um projeto novo e vazio.

## Modelo incluído

- `finance_settings`: percentuais globais configuráveis; taxa de administração de aluguel começa em 10%, multa e juros começam em 0 até serem configurados.
- `finance_commission_rules`: comissão percentual ou fixa por corretor afiliado e tipo de negócio. A comissão de locação é opcional e informada manualmente; se não houver regra ativa, o corretor não recebe comissão pelo módulo financeiro.
- `finance_sales` e `finance_sale_installments`: venda ligada a um imóvel, comprador e corretor; sinal e parcelas ligam-se a lançamentos de entrada.
- `finance_leases`, `finance_rent_charges`, `finance_remittances` e `finance_remittance_deductions`: contrato, cobranças, cálculo do repasse e descontos detalhados.
- `finance_entries` e `finance_payments`: agenda central prevista e pagamentos integrais realizados. Juros e multa ficam separados do principal.
- `finance_expense_rules` e `finance_expenses`: recorrência semanal, mensal ou anual, categoria, centro de custo e anexo.
- `finance_categories` e `finance_cost_centers`: classificações iniciais editáveis; despesas de exemplo incluem escritório, marketing, salários, impostos e software.
- `finance_commissions`: previsão por recebimento, com registro da regra usada e vínculo ao lançamento que origina a comissão.
- `finance_entries_with_status`: exibe “atrasada” calculando o vencimento, sem depender de uma tarefa diária.
- `finance_daily_cashflow` e `finance_monthly_cashflow`: somam entradas, saídas e resultado líquido pelas datas efetivas de pagamento, no fuso de São Paulo.
- `finance_client_options`: opção restrita para o financeiro selecionar cliente pelo nome. Não expõe documentos, telefones, renda ou observações.
- `finance_agent_options`: lista apenas id e nome dos corretores ativos para configurar comissões, sem liberar leitura geral dos perfis.

Todos os valores monetários usam `NUMERIC(14,2)`. Percentuais usam precisão decimal própria. Movimentos pagos são apurados pela data efetiva do pagamento; ainda não há saldo de abertura nem contas bancárias separadas.

## Permissões

- **Admin:** acesso completo ao financeiro e consulta exclusiva ao log de auditoria.
- **Financeiro:** acesso completo ao módulo financeiro e às configurações financeiras; não recebe acesso à administração de usuários nem ao log de auditoria.
- **Corretor:** leitura apenas dos próprios negócios, parcelas/cobranças relacionadas, lançamentos identificados com seu usuário e próprias comissões. Não acessa regras, despesas gerais, repasses de outros contratos, configurações ou auditoria.
- Exclusões físicas são bloqueadas para as tabelas financeiras; os registros devem ser cancelados, revertidos ou desativados para manter o histórico.
- Um cliente ligado a uma venda ou contrato não pode ser excluído definitivamente. A rotina de anonimização do CRM permanece disponível para preservar os vínculos financeiros sem manter os dados pessoais originais.
- Comprovantes e anexos ficam em bucket privado, acessível somente a admin e financeiro.

## Conferência manual da Fase 1

Faça a conferência em um projeto Supabase de desenvolvimento, com contas separadas para admin, financeiro e pelo menos dois corretores:

1. Confirme em **Usuários** que o admin consegue criar uma conta financeira e que ela consegue entrar no CRM.
2. Depois de aplicar a migração 012, confirme que a conta Financeiro só consegue consultar a própria linha em `profiles`; leitura de outros perfis deve retornar negada/vazia. A view `finance_agent_options` deve continuar listando somente id e nome de corretores ativos.
3. Como financeiro, consulte `finance_settings`, `finance_commission_rules`, `finance_categories` e `finance_cost_centers`; a leitura e edição devem funcionar.
4. Como financeiro, consulte `finance_client_options`; devem aparecer somente id, nome, corretor responsável e papéis, sem campos pessoais adicionais.
5. Como corretor, a consulta de `finance_agent_options` deve ser negada.
6. Como financeiro, tente consultar `audit_logs` e administrar usuários; ambas as operações devem ser negadas.
7. Insira lançamentos de entrada associados aos corretores A e B. Cada corretor deve conseguir consultar apenas seus lançamentos e negócios, sem inserir, editar ou excluir registros financeiros.
8. Confira que `finance_entries_with_status` exibe `atrasada` quando o vencimento passou, `a_vencer` antes do vencimento e os estados persistidos para pagos/cancelados.
9. Insira uma baixa integral em um lançamento de teste: o lançamento deve passar para pago. Tente baixa parcial: o banco deve rejeitar. Reverta uma baixa com justificativa e confira o retorno do lançamento para aberto.
10. Como admin, consulte `audit_logs` e confirme que inserções, edições, reversões e cancelamentos financeiros registram usuário, horário e campos alterados.
11. Como corretor, tente ler o bucket `finance-files`; o acesso deve ser negado. Como financeiro, envie e leia um PDF ou imagem de teste.
12. Tente excluir um cliente ligado a uma venda/contrato: a exclusão deve ser bloqueada com orientação para anonimizar; a anonimização deve manter os vínculos do histórico financeiro.

Use sessões reais de cada perfil. Não valide RLS com a chave `service_role`, pois ela ignora as políticas.

## Fase 2 — vendas e comissões

A migração `009_finance_sales.sql` foi aplicada no Supabase conforme confirmado durante o desenvolvimento. As telas de vendas e comissões ficam em `/financeiro`; a configuração de multas, juros e regras por corretor está em `/financeiro/configuracoes`.

- Uma venda registra um imóvel, um comprador, um corretor, um sinal opcional e parcelas mensais. O banco valida a soma e grava tudo de forma atômica.
- O imóvel passa para vendido ao registrar o contrato; se a venda sem recebimentos for cancelada, ele retorna ao status anterior.
- A comissão percentual usa o valor total da venda. A comissão fixa ou percentual é distribuída proporcionalmente entre sinal e parcelas, com a diferença de arredondamento absorvida na última parcela.
- Cada comissão fica prevista no contrato e só vira lançamento a pagar quando seu recebimento correspondente é baixado integralmente.
- Multa e juros seguem os percentuais gravados no lançamento: multa única e juros simples proporcionais a dias de atraso, com mês de 30 dias. O valor recebido é o principal mais os encargos calculados.
- Para reverter um recebimento, qualquer pagamento já feito da comissão correspondente deve ser estornado antes. A venda muda para concluída quando todos os recebimentos forem quitados.
- Testes automatizados da preparação dos valores em centavos, divisão de parcelas, vencimentos mensais, rateio de comissão e carregamento paginado: `npm run test:finance`.

### Conferência manual da Fase 2

Em um projeto Supabase de desenvolvimento, depois de aplicar `009_finance_sales.sql`:

1. Configure percentuais e uma regra de comissão para um corretor ativo; confirme que regras podem ser percentuais ou valores fixos.
2. Registre uma venda com sinal e três parcelas. Confira que o total das entradas bate exatamente com o contrato, inclusive se houver centavos que não dividem igualmente.
3. Confira o status do imóvel como vendido, as parcelas como a vencer e as comissões como previstas, proporcionais entre os recebimentos.
4. Registre uma baixa integral. Confira que a parcela fica paga, a comissão correspondente vira a pagar e um lançamento de saída aparece pelo valor calculado.
5. Baixe a comissão. Confira que ela fica paga. Tente reverter primeiro o recebimento com a comissão paga: deve ser bloqueado até estornar a comissão.
6. Configure multa e juros, crie uma nova venda e registre pagamento após o vencimento. Confira os encargos com multa única e juros simples por dia; confirme que os lançamentos antigos preservam os percentuais anteriores.
7. Cancele uma venda sem recebimentos; o imóvel deve retornar ao status anterior e os lançamentos serem cancelados. Uma venda com recebimentos não pode ser cancelada sem estornar os movimentos.
8. Acesse com dois corretores. Cada um deve ver apenas suas vendas e comissões; não deve criar vendas nem registrar pagamentos.

## Fase 3 — aluguéis e repasses

A migração `010_finance_rentals.sql` e a tela `/financeiro/alugueis` foram preparadas localmente. O usuário confirmou que a migração 010 está aprovada/aplicada. Ela depende de `008` e `009`. Nenhum registro financeiro de teste foi persistido na base de produção durante esta etapa.

- O financeiro/admin cadastra um contrato ligado a imóvel, locatário, proprietário e corretor e altera o status do imóvel para alugado. A comissão do corretor é opcional e só é criada quando existir uma regra manual ativa para aquele corretor afiliado.
- A criação gera até 12 cobranças mensais. É possível gerar mais cobranças em blocos de 12; a baixa de um aluguel estende automaticamente o horizonte.
- O primeiro período pode ser proporcional aos dias contratados. O vencimento respeita o dia escolhido, limitado ao último dia do mês.
- O reajuste anual está implementado como percentual fixo informado no contrato. O nome do índice (por exemplo, IPCA) é apenas informativo nesta versão; não há consulta automática ao índice.
- Quando configurada manualmente, a comissão do corretor é única por contrato e fica vinculada ao primeiro recebimento integral. Não há percentual de comissão padrão para aluguel.
- Após o recebimento do aluguel, o sistema gera repasse pendente com taxa de administração aplicada ao principal recebido, encargos de atraso incluídos no bruto do proprietário e descontos lançados pelo financeiro subtraídos. O repasse vence cinco dias após o recebimento por padrão, podendo ser agendado para outra data.
- O financeiro/admin registra a baixa integral do repasse e anexa comprovante ao bucket privado. O corretor visualiza apenas os próprios contratos, cobranças e comissões.
- Cancelamento de contrato só é permitido sem recebimentos. Um contrato com histórico financeiro deve ser encerrado, preservando os lançamentos já feitos.

### Conferência manual da Fase 3

Em um Supabase de desenvolvimento com `010_finance_rentals.sql` e `013_finance_rent_paid_total.sql` aplicadas:

1. Depois de aplicar a migração 018, confira os padrões gerais: 100% do primeiro aluguel e 10% nos seguintes. Selecione um corretor e registre uma exceção de retenção; confirme que isso não cria comissão.
2. Crie um contrato com período parcial e confira imóvel alugado, cobrança proporcional, vencimento e as taxas gravadas no contrato. Sem comissão individual ativa, a criação deve funcionar e não gerar comissão.
3. Gere outro bloco de 12 cobranças; execute novamente e confirme que não duplica períodos.
4. Baixe o primeiro aluguel: confira que 100% fica no caixa da imobiliária e não há repasse de valor zero. Baixe o segundo: confira retenção padrão de 10%, repasse de 90% ao proprietário antes de descontos, e taxa sobre o principal mesmo se houver multa/juros. Se houver comissão manual, confira que ela é liberada após o primeiro recebimento integral.
5. Adicione um desconto, agende o repasse, registre a baixa e anexe/abra um comprovante.
6. Reabra o contrato e confira reajuste anual e fim do contrato; tente cancelar depois de recebimento e confirme que o banco bloqueia.
7. Reverta recebimento e repasse em sequência, confirmando que o banco impede reverter o aluguel enquanto o repasse ou comissão estiverem pagos.
8. Acesse com dois corretores e confira que cada um enxerga apenas os contratos e comissões próprios.

## Fase 4 — despesas e fluxo consolidado

A migração `011_finance_cashflow_expenses.sql` e as telas `/financeiro/despesas` e `/financeiro/fluxo-caixa` estão preparadas localmente. O usuário confirmou que a migração 011 foi executada com sucesso no Supabase. As listas financeiras paginam as consultas para evitar o limite padrão de linhas do Supabase. A validação automatizada local passou nos 19 testes financeiros; a checagem prática de RLS ainda requer sessões separadas por perfil no Supabase.

### Correção de escopo de leitura dos perfis

A revisão de segurança encontrou que a política `profiles_read` da migração 008 permitia ao perfil Financeiro ler todos os registros da tabela `profiles`. A migração `012_finance_profile_read_scope.sql` restaura o escopo para o próprio perfil e admin; o Financeiro continua vendo os corretores ativos apenas pela view limitada `finance_agent_options` (id e nome). **A migração 012 foi aplicada e conferida no Supabase.**

A migração `013_finance_rent_paid_total.sql` acrescenta `paid_total` à view de cobranças de aluguel, somando baixas não estornadas. O card “Aluguéis recebidos” passa a incluir principal, multa e juros efetivamente recebidos. A migração 013 foi aplicada.

A migração `014_finance_unique_active_commission_rules.sql` impede que um corretor tenha mais de uma regra ativa para o mesmo tipo de negócio. A migração 014 foi aplicada e o índice foi conferido no Supabase.

As consultas em `outputs/verificar_migracoes_financeiras.sql` conferem a política, a coluna `paid_total`, a definição da view e o índice de regras ativas. A migração 015 foi executada com sucesso; a validação do CEP e da agenda também foi confirmada durante a revisão manual.

A migração `016_broker_compatible_properties.sql` acrescenta uma função restrita para a Visão Geral do corretor mostrar imóveis disponíveis compatíveis com interesses de clientes de toda a equipe. Ela retorna apenas o nome do cliente e os dados do imóvel necessários para a oportunidade; contatos e demais dados da ficha continuam protegidos pela RLS. O usuário confirmou que a migração 016 foi executada no Supabase.

- Admin e financeiro podem cadastrar despesas avulsas ou recorrentes semanais, mensais ou anuais; recorrências geram até 12 meses de lançamentos previstos e podem ser ampliadas ou pausadas.
- Despesas em aberto podem ser editadas ou canceladas, podem receber baixa integral e aceitar comprovante no bucket privado `finance-files`.
- O painel reúne realizado e previsto, saldo do período e acumulado, a receber, a pagar e inadimplência; gráfico mensal mostra seis meses realizados e seis projetados.
- Os filtros permitem consultar período, tipo de movimento, status, imóvel, corretor, cliente e categoria. Os cards, a inadimplência, o saldo acumulado e o gráfico mensal respeitam os filtros de movimento, status e vínculo; a janela do gráfico continua nos seis meses anteriores e nos próximos seis. É possível agrupar a lista por dia, mês ou ano.
- CSV baixa a lista filtrada; a opção PDF abre o diálogo de impressão do navegador, onde se escolhe “Salvar como PDF”.
- Os cálculos de agregação e exportação CSV mantêm dinheiro em centavos inteiros no código local. Cards de vendas, comissões, aluguéis, repasses e despesas também agregam valores em centavos, sem somas fracionárias de ponto flutuante.

### Conferência manual da Fase 4

Depois de revisar e aplicar `011_finance_cashflow_expenses.sql` em um Supabase de desenvolvimento:

1. Como admin/financeiro, crie uma despesa avulsa e uma recorrente mensal; confira valores, categoria, centro de custo e vencimentos criados.
2. Execute novamente a geração de recorrências e confirme que os vencimentos não duplicam; pause a regra e confirme que novas ocorrências deixam de ser geradas.
3. Edite e cancele uma despesa aberta; tente editar após pagar e confirme que o banco bloqueia.
4. Registre pagamento com encargos quando aplicável e anexe/abra comprovante.
5. Compare os cards com as baixas e lançamentos previstos em intervalos diário, mensal e anual; confira filtro por categoria, corretor, cliente e imóvel.
6. Exporte um CSV com filtros ativos; confira acentos, separadores e centavos. Use a impressão para salvar relatório PDF.
7. Acesse como corretor e confirme que despesas e fluxo consolidado estão bloqueados.
8. Confirme no `audit_logs` que criação, alteração, baixa, cancelamento e pausa da recorrência registram usuário e valores alterados.

Os testes locais de cálculos financeiros podem ser executados com `npm run test:finance`. A validação final de RLS e integração exige sessões separadas de admin, financeiro e corretores num Supabase de desenvolvimento.

## Regra de retenção da imobiliária — migração 018

A migração `018_finance_rental_retention_policy.sql` aplica os percentuais padrão de **100% do primeiro aluguel para a imobiliária** e **10% de administração nos meses seguintes**. O proprietário recebe o restante depois da taxa e dos descontos cadastrados. Cada contrato grava os percentuais usados na sua criação; os valores gerais novos valem para contratos futuros.

Na tela **Financeiro → Configurações**, admin e financeiro podem ajustar os padrões e cadastrar exceções de retenção por corretor. Essas exceções ficam separadas da comissão. A comissão do corretor é cadastrada manualmente somente para corretores afiliados; locações sem essa regra não geram comissão. Contratos existentes preservam a taxa mensal que já tinham; os novos usam o padrão de 100% no primeiro aluguel e 10% nos seguintes.

No primeiro recebimento, quando o valor líquido do proprietário é zero, o sistema não cria um repasse fictício de R$ 0. Nos meses seguintes, cria o repasse com o líquido calculado. A migração não acessa pagamentos nem recalcula repasses existentes.
