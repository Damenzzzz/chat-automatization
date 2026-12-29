from typing import Any

from app.chains.after_purchase import AfterPurchase
from app.chains.after_visit import AfterVisit
from app.chains.back_in_stock import BackInStock
from app.chains.base import Chain
from app.chains.freed_slot import FreedSlot
from app.chains.new_product import NewProduct
from app.chains.no_show import NoShow
from app.chains.question_repeat import QuestionRepeat
from app.chains.slow_lead import SlowLead
from app.chains.tender_won import TenderWon

CHAINS: dict[str, Chain[Any]] = {
    chain.kind: chain
    for chain in (
        BackInStock(),
        FreedSlot(),
        AfterPurchase(),
        AfterVisit(),
        NoShow(),
        NewProduct(),
        TenderWon(),
        SlowLead(),
        QuestionRepeat(),
    )
}
