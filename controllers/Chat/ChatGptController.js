// controllers/chat/chatController.js
const Anthropic = require("@anthropic-ai/sdk");
const { claudeApiKey, claudeModel, claudeEffort } = require("../../config/env");

const anthropic = new Anthropic({
  apiKey: claudeApiKey,
});

exports.sendMessage = async (req, res) => {
  try {
    const { message } = req.body;

    // Validação básica
    if (!message) {
      return res.status(400).json({ 
        message: "O corpo da requisição deve conter uma 'message'." 
      });
    }

    // Chamada para a API da Anthropic (Claude)
    const response = await anthropic.messages.create({
      model: claudeModel,
      output_config: { effort: claudeEffort },
      messages: [
        { role: "user", content: message }
      ],
      system: "Você é um assistente útil integrado a um sistema de gerenciamento de projetos.",
      // Limita o tamanho da resposta para economizar. O pensamento do modelo
      // também conta nesse limite, por isso a folga acima dos 500 de antes.
      max_tokens: 1500,
    });

    // A resposta pode começar com um bloco de pensamento: lê só os de texto.
    const responseText = response.content
      .filter((bloco) => bloco.type === "text")
      .map((bloco) => bloco.text)
      .join("");

    // Retorna a resposta para o seu Frontend em Flutter
    res.json({
      response: responseText,
      usage: response.usage // Opcional: para você monitorar o gasto de tokens
    });

  } catch (error) {
    console.error("Erro ao chamar Claude:", error);
    
    // Tratamento de erro específico da Anthropic
    if (error.status) {
      return res.status(error.status).json({ error: error.message });
    }
    
    res.status(500).json({ 
      error: "Erro interno ao processar mensagem com a IA." 
    });
  }
};